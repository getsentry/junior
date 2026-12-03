// One Junior app for one parity test, on the Turn engine that it names. The
// test sends input only as signed Slack webhooks or dashboard API requests,
// and reads only what people see: Slack posts and the Conversation's events.
// Only `drain()` differs: main runs Turns from the in-process work queue, and
// core runs them from the local Vercel Queues server.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bypass, http, HttpResponse, passthrough } from "msw";
import { onTestFinished, vi, type TestOptions } from "vitest";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import {
  createJuniorApi,
  type ConversationWorkQueue,
  type JuniorApiVariables,
} from "@/api";
import { createApp, defineJuniorPlugins } from "@/app";
import type { JuniorAppPaths } from "@/app/context-types";
import { attachmentUploadSchema } from "@/api/schema/conversation-attachment-upload";
import { acceptedConversationMessageSchema } from "@/api/schema/conversation-create";
import type { RuntimeLimits } from "@/chat/config";
import { readConversationMetadata } from "@/chat/conversations/metadata/store";
import {
  createTimerWatch,
  createWatch,
  type CreateWatchInput,
} from "@/chat/events/store";
import { upsertIdentity } from "@/chat/identities/sql";
import type { AutomationTask } from "@/chat/automations/task";
import { resolveAppContentPaths, resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import { WAIT_WAKE_KEY_PREFIX } from "@/core/turn/wait";
import {
  juniorConversationEvents,
  juniorTurnInbox,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";
import { startCoreTurnQueue } from "./core-turn-queue";
import { installGateway } from "./ai-gateway";
import { freeLocalPort } from "./local-port";
import { createInProcessWorkQueue } from "./in-process-work-queue";
import { createLocalSandboxProvider } from "./local-sandbox-provider";
import { createPluginTaskDedupe } from "./plugin-task-queue";
import { type TestSkill, writeTestSkill } from "./skill-dirs";
import { slackApiOutbox } from "./slack-api-outbox";
import { authTestOk, conversationsRepliesPage } from "./slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "./slack/factories/ids";
import { createSlackWebhookTestClient } from "./slack/webhook-client";

export type Engine = "main" | "core";

const ADMIN_EMAIL = "admin@example.com";
const FIXTURE_VIEWER_HEADER = "x-fixture-viewer";

/** The engines that each parity test runs on. */
export const ENGINES: Engine[] = ["main", "core"];

const SLACK_TEAM_ID = "T123";
const SCHEDULER_SECRET = "parity-scheduler-secret";
const WEB_VIEWER_EMAIL = "alice@example.com";
// A drain that is not idle by then fails, so a stuck Turn fails its test.
const IDLE_TIMEOUT_MS = 10_000;
// Marks the fixture's own call that brings a retried message back.
const RETRY_NOW = "x-fixture-retry-now";

/**
 * Test options for a test of a known core gap: the core run must fail. When
 * core closes the gap, that run fails, so the marker must go.
 */
export function coreGap(engine: Engine): TestOptions {
  return { fails: engine === "core" };
}

/**
 * Test options for a test that main fails at times through a known race that
 * cutover removes: main's run is skipped, and core's run stays required.
 */
export function mainRace(engine: Engine): TestOptions {
  return { skip: engine === "main" };
}

/** One stored Conversation event, as the dashboard transcript reads it. */
export interface ConversationEvent {
  type: string;
  payload: Record<string, unknown>;
}

/**
 * Start the app on `engine` for the current test, with its `plugins`,
 * `skills` and `limits`. The app and its queues close when the test ends.
 */
export async function createEngineFixture({
  allowedDomains,
  dashboardUrl,
  engine,
  limits,
  plugins,
  skills,
}: {
  /** Only Slack authors with a verified email on these domains get a Turn. */
  allowedDomains?: string[];
  /**
   * Where the dashboard is served, so Junior builds dashboard links. The
   * dashboard app itself is an empty stub. Not with `plugins`.
   */
  dashboardUrl?: string;
  engine: Engine;
  limits?: RuntimeLimits;
  plugins?: PluginRegistration[];
  /** Skills that the app's skill directory holds, besides the built-in ones. */
  skills?: TestSkill[];
}) {
  vi.stubEnv("JUNIOR_SCHEDULER_SECRET", SCHEDULER_SECRET);
  // The last test's teardown lets its held Turns finish after the Slack mock
  // reset, so their posts would count here.
  resetSlackApiMockState();
  mswServer.use(
    http.post("https://slack.com/api/auth.test", () =>
      HttpResponse.json(authTestOk({ userId: TEST_BOT_USER_ID })),
    ),
  );
  const model = await installGateway();
  const workQueue = createInProcessWorkQueue();
  const background = new Set<Promise<unknown>>();
  const errors: unknown[] = [];
  const track = (task: Promise<unknown>) => {
    const tracked = task.catch((error: unknown) => {
      errors.push(error);
    });
    background.add(tracked);
    void tracked.finally(() => background.delete(tracked));
  };
  let appWorkQueue: ConversationWorkQueue | undefined;
  // Sandboxes are temp directories on this host, on both engines.
  const sandbox = createLocalSandboxProvider();
  // The test's skills replace the app's skill directory.
  let paths: JuniorAppPaths | undefined;
  if (skills) {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-engine-skills-"),
    );
    onTestFinished(() => fs.rm(skillRoot, { recursive: true, force: true }));
    for (const skill of skills) await writeTestSkill(skillRoot, skill);
    paths = {
      ...resolveAppContentPaths(process.cwd()),
      skillRoots: [skillRoot],
    };
  }
  const deployed = await createApp({
    allowedDomains,
    paths,
    ...(dashboardUrl
      ? {
          build: {
            botName: "junior",
            createDashboardApp: () => new Hono(),
            pluginRuntimeRegistrations: [],
            systemPrompts: await buildSystemPrompts(
              [],
              "junior",
              resolveAppPaths().home,
            ),
          },
          dashboard: { baseURL: dashboardUrl },
        }
      : undefined),
    turnEngine: engine,
    // Core's Turn queue is a local queue server on this port.
    queue: {
      apiUrl:
        engine === "core"
          ? `http://127.0.0.1:${await freeLocalPort()}`
          : undefined,
    },
    // Recall and extraction call the model on their own; no parity test
    // covers them yet.
    memory: { disableRecall: true, disableExtraction: true },
    limits,
    sandbox: { provider: sandbox },
    plugins: plugins && defineJuniorPlugins(plugins),
    conversationWorkQueue: (consume) =>
      (appWorkQueue = workQueue.connect(consume)),
    // A core Turn's end tasks can run twice for one Turn, and the queue
    // drops the second send of each task, as the real sender keys it.
    pluginTaskQueue: (consume) => {
      const firstSend = createPluginTaskDedupe();
      return {
        send: async (message, options) => {
          if (firstSend(message, options)) track(consume(message));
        },
      };
    },
    backgroundCompactionQueue: (consume) => ({
      send: async (message) => track(consume(message)),
    }),
    waitUntil: (task) => track(typeof task === "function" ? task() : task),
  });
  // While set, core's queue holds its pushes, as main's queue holds its
  // deliveries, so inputs that arrive meanwhile wait together.
  let corePushGate: Promise<void> | undefined;
  const turnQueue = await startCoreTurnQueue(deployed.context, {
    fetch: async (request) => {
      await corePushGate;
      return await deployed.app.request(request);
    },
    track,
  });
  // A held input's wake, such as at the end of an Event's wait, and the wake
  // at a Turn's `wait_until` wait here until `advanceTime` makes them due,
  // and then go to the queue server. `placeInputs` in
  // `src/core/turn/schedule.ts` keys the first `hold:`.
  const heldWakes = new Set<{ dueAtMs: number; request: Request }>();
  const delaySeconds = (request: Request) =>
    Number(request.headers.get("vqs-delay-seconds") ?? 0);
  const isHoldWake = (request: Request) => {
    const key = request.headers.get("vqs-idempotency-key") ?? "";
    return (
      (key.startsWith("hold:") || key.startsWith(WAIT_WAKE_KEY_PREFIX)) &&
      delaySeconds(request) > 0
    );
  };
  if (turnQueue) {
    mswServer.use(
      http.post(`${turnQueue.url.origin}/*`, ({ request }) => {
        if (!isHoldWake(request)) return passthrough();
        heldWakes.add({
          dueAtMs: Date.now() + delaySeconds(request) * 1000,
          request: request.clone(),
        });
        // Vercel Queues' reply to a message that it accepted with no id.
        return new HttpResponse(null, { status: 202 });
      }),
    );
  }
  const sendDueWakes = async () => {
    for (const wake of heldWakes) {
      if (wake.dueAtMs > Date.now()) continue;
      heldWakes.delete(wake);
      const headers = new Headers(wake.request.headers);
      headers.delete("vqs-delay-seconds");
      const response = await fetch(
        bypass(wake.request.url, {
          method: "POST",
          headers,
          body: await wake.request.arrayBuffer(),
        }),
      );
      if (!response.ok) {
        throw new Error(`The queue server returned ${response.status}`);
      }
    }
  };
  // Core's queue server holds other delayed wakes, such as a retry's, unseen.
  let coreWakeDueAtMs = 0;
  // A message whose consumer asked to retry it, such as a Slack receipt
  // that waits for its Turn's replies, comes back when its lease ends. The
  // app sets a lease's end with PATCH and acks its message with DELETE.
  const retryLeases = new Set<string>();
  const noteDelayedWake = ({ request }: { request: Request }) => {
    if (!turnQueue || !request.url.startsWith(turnQueue.url.origin)) return;
    if (isHoldWake(request)) return;
    const lease = new URL(request.url).pathname.match(/^.*\/lease\/[^/]+/)?.[0];
    if (
      lease &&
      request.method === "PATCH" &&
      !request.headers.has(RETRY_NOW)
    ) {
      retryLeases.add(lease);
    }
    if (lease && request.method === "DELETE") retryLeases.delete(lease);
    if (lease) return;
    coreWakeDueAtMs = Math.max(
      coreWakeDueAtMs,
      Date.now() + delaySeconds(request) * 1000,
    );
  };
  mswServer.events.on("request:start", noteDelayedWake);
  onTestFinished(() => {
    mswServer.events.removeListener("request:start", noteDelayedWake);
  });
  // Settled work can start more work, such as core's delivery after its
  // wake, so wait until none is left.
  const settle = async () => {
    while (workQueue.pending().length > 0 || background.size > 0) {
      // A closed queue ends a delayed wake at once.
      while (workQueue.startDelayedDelivery());
      await Promise.allSettled([...workQueue.pending(), ...background]);
    }
  };
  // No reply of this test may reach a later one.
  onTestFinished(async () => {
    model.releaseHeld();
    workQueue.close();
    await settle();
    // Closing waits for running pushes, and their work may still post.
    await turnQueue?.close();
    await settle();
    await deployed.context.close();
    await sandbox.close();
  });

  const slack = createSlackWebhookTestClient({
    signingSecret: process.env["SLACK_SIGNING_SECRET"] ?? "",
  });
  let eventSequence = 0;
  // A Slack ts that a test names is a label. Its first use gives it the
  // fixture clock's time, so a message sent later has a later ts, as in Slack.
  const slackTsByLabel = new Map<string, string>();
  let lastSlackTsMicros = 0;
  const slackTs = (label: string): string => {
    const known = slackTsByLabel.get(label);
    if (known) return known;
    lastSlackTsMicros = Math.max(Date.now() * 1000, lastSlackTsMicros + 1);
    const seconds = Math.floor(lastSlackTsMicros / 1_000_000);
    const micros = String(lastSlackTsMicros % 1_000_000).padStart(6, "0");
    const ts = `${seconds}.${micros}`;
    slackTsByLabel.set(label, ts);
    return ts;
  };

  // Slack answers a thread's history with the messages people sent in it.
  const sentMessages: Array<Record<string, unknown>> = [];
  mswServer.use(
    http.post(
      "https://slack.com/api/conversations.replies",
      async ({ request }) => {
        const params = new URLSearchParams(await request.text());
        const threadTs = params.get("ts") ?? undefined;
        return HttpResponse.json(
          conversationsRepliesPage({
            messages: sentMessages.filter(
              (message) =>
                message["channel"] === params.get("channel") &&
                message["thread_ts"] === threadTs,
            ),
            threadTs,
          }),
        );
      },
    ),
  );

  const postSlackEvent = async (
    event: Record<string, unknown>,
    delivery: { eventId?: string; retryNum?: number } = {},
  ): Promise<string> => {
    const { channel, text, ts } = event;
    const sentBefore = sentMessages.some(
      (message) => message["ts"] === ts && message["channel"] === channel,
    );
    if (typeof text === "string" && typeof ts === "string" && !sentBefore) {
      sentMessages.push({
        type: "message",
        channel,
        user: event["user"],
        text,
        ts,
        thread_ts: event["thread_ts"] ?? ts,
      });
    }
    eventSequence += 1;
    const eventId = delivery.eventId ?? `EvPARITY${eventSequence}`;
    const signed = slack.event({
      token: "test-token",
      team_id: SLACK_TEAM_ID,
      api_app_id: "A_TEST",
      type: "event_callback",
      event_id: eventId,
      event_time: Math.floor(Date.now() / 1000),
      event,
    });
    const headers = new Headers(signed.headers);
    if (delivery.retryNum !== undefined) {
      headers.set("x-slack-retry-num", String(delivery.retryNum));
      headers.set("x-slack-retry-reason", "http_timeout");
    }
    const response = await deployed.app.request(
      new Request(signed, { headers }),
    );
    if (response.status !== 200) {
      throw new Error(`Slack webhook returned ${response.status}`);
    }
    return eventId;
  };
  const slackMessage = (args: {
    text: string;
    ts: string;
    threadTs?: string | undefined;
  }) => ({
    user: TEST_USER_ID,
    text: args.text,
    channel: TEST_CHANNEL_ID,
    ts: slackTs(args.ts),
    event_ts: slackTs(args.ts),
    ...(args.threadTs ? { thread_ts: slackTs(args.threadTs) } : undefined),
  });

  const retryNow = async () => {
    if (!turnQueue) return;
    const leases = [...retryLeases];
    retryLeases.clear();
    for (const lease of leases) {
      // A lease that ended meanwhile answers 409, and has nothing to retry.
      await fetch(new URL(`${lease}/visibility`, turnQueue.url.origin), {
        method: "PATCH",
        headers: {
          authorization: "Bearer fixture",
          [RETRY_NOW]: "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ visibilityTimeoutSeconds: 0 }),
      });
    }
  };

  const drain = async (): Promise<void> => {
    const startedAtMs = Date.now();
    for (;;) {
      // A main wake that waits for the clock is not work: `advanceTime`
      // starts it once it is due.
      const pending = [...workQueue.running(), ...background];
      if (pending.length === 0) {
        // Let work that a finished delivery started reach a queue.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const idle = workQueue.running().length === 0 && background.size === 0;
        // With no push running, each lease left is a retry's backoff, which
        // is not behavior, so its message comes back now.
        if (idle && retryLeases.size > 0) {
          await retryNow();
          continue;
        }
        if (idle && Date.now() >= coreWakeDueAtMs) break;
        if (idle) {
          // The server pushes a due wake on its own timer.
          await new Promise((resolve) =>
            setTimeout(resolve, coreWakeDueAtMs - Date.now() + 50),
          );
        }
        continue;
      }
      // A main wake only tells the worker to check its Conversation, so a
      // wake that waits for its delay can come early, unless the worker asked
      // for more time.
      if (background.size === 0 && workQueue.startDelayedDelivery()) continue;
      const deadline =
        Math.max(startedAtMs, workQueue.latestStartAtMs(), coreWakeDueAtMs) +
        IDLE_TIMEOUT_MS;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(`Not idle within ${IDLE_TIMEOUT_MS / 1000} seconds`);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Check again when any work ends, since a delayed wake can start early
      // once nothing else runs.
      await Promise.race([
        ...pending.map((each) =>
          each.then(
            () => undefined,
            () => undefined,
          ),
        ),
        new Promise((resolve) => {
          timer = setTimeout(resolve, remainingMs);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    const unexpected = model.takeUnexpected();
    if (unexpected.length > 0) {
      throw new Error(`The model got no reply for: ${unexpected.join(", ")}`);
    }
    const failed = [...workQueue.takeErrors(), ...errors.splice(0)];
    if (failed.length > 0) {
      throw new AggregateError(failed, "Background work failed");
    }
  };

  // Time passes: `Date` moves forward, and the times that core compares with
  // Postgres' clock move back: inbox rows, retry backoffs, waits, leases and
  // reply retries. Main's wakes and core's held wakes that are now due start.
  const advanceTime = async (seconds: number) => {
    // The sends of running work reach the queue first.
    while (background.size > 0) {
      await Promise.allSettled(background);
    }
    installTestClock().set(Date.now() + seconds * 1000);
    const db = deployed.context.sql.db();
    const back = sql`${seconds}::integer * interval '1 second'`;
    await db
      .update(juniorTurnInbox)
      .set({ createdAt: sql`${juniorTurnInbox.createdAt} - ${back}` });
    await db.update(juniorTurns).set({
      notBefore: sql`${juniorTurns.notBefore} - ${back}`,
      waitUntil: sql`${juniorTurns.waitUntil} - ${back}`,
      leaseExpiresAt: sql`${juniorTurns.leaseExpiresAt} - ${back}`,
    });
    await db
      .update(juniorTurnOutbox)
      .set({ nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - ${back}` });
    workQueue.startDueDeliveries();
    await sendDueWakes();
  };

  const heartbeat = async () => {
    const response = await deployed.app.request(
      new Request("http://fixture.localhost/api/internal/heartbeat", {
        headers: { authorization: `Bearer ${SCHEDULER_SECRET}` },
      }),
    );
    if (response.status !== 202) {
      throw new Error(`Heartbeat returned ${response.status}`);
    }
  };

  // The dashboard package mounts this API and signs people in, and junior's
  // tests can't import it. Its sign-in is the one part the fixture skips: each
  // request names its viewer's email in a header that only this mount reads.
  const dashboardApi = new Hono<{ Variables: JuniorApiVariables }>();
  dashboardApi.use("*", async (context, next) => {
    const email = context.req.header(FIXTURE_VIEWER_HEADER) ?? "";
    const viewer = await resolveViewerUser(deployed.context, email);
    if (!viewer) throw new Error(`Expected a viewer for ${email}`);
    context.set("viewer", viewer);
    await next();
  });
  dashboardApi.route(
    "/",
    createJuniorApi({
      app: deployed.context,
      conversationWorkQueue: appWorkQueue,
      waitUntil: (task) => track(typeof task === "function" ? task() : task),
    }),
  );
  const dashboardRequest = async (
    viewerEmail: string,
    url: string | URL,
    init?: RequestInit,
  ) => {
    const headers = new Headers(init?.headers);
    headers.set(FIXTURE_VIEWER_HEADER, viewerEmail);
    const response = await dashboardApi.request(
      new URL(url, "http://fixture.localhost"),
      { ...init, headers },
    );
    if (!response.ok) {
      throw new Error(
        `${url} returned ${response.status}: ${await response.text()}`,
      );
    }
    return response;
  };
  const webRequest = async (path: string, init: RequestInit) =>
    await dashboardRequest(WEB_VIEWER_EMAIL, path, init);
  const postJson = async (path: string, body: unknown) =>
    await webRequest(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  let adminSignedIn = false;
  const adminRequest = async (url: string | URL, init?: RequestInit) => {
    if (!adminSignedIn) {
      await resolveViewerUser(deployed.context, ADMIN_EMAIL);
      await setUserAdminFromSql(
        deployed.context,
        deployed.context.sql.db(),
        ADMIN_EMAIL,
        true,
      );
      adminSignedIn = true;
    }
    return await dashboardRequest(ADMIN_EMAIL, url, init);
  };
  const serviceAccountPath = (provider: string) =>
    `/api/service-accounts/${encodeURIComponent(provider)}`;

  return {
    model,
    drain,
    /**
     * `seconds` pass with no input, such as an Event's wait. A delayed
     * delivery or wake that comes due starts on the next `drain()`.
     */
    advanceTime,
    /** The heartbeat route runs, as its cron calls it. */
    heartbeat,
    /**
     * The person opens an authorization link and approves, so the provider
     * sends them to the app's OAuth callback route.
     */
    approve: async (link: string) => {
      const approval = await fetch(link, { redirect: "manual" });
      const location = approval.headers.get("location");
      if (!location) {
        throw new Error(`The authorization link returned ${approval.status}`);
      }
      const response = await deployed.app.request(location);
      if (!response.ok) {
        throw new Error(`The OAuth callback returned ${response.status}`);
      }
    },
    /** A dashboard request as the viewer with this email. */
    dashboardRequest,
    /** Any other request reaches the app, such as a webhook. */
    request: async (path: string, init?: RequestInit) =>
      await deployed.app.request(path, init),
    /**
     * An Admin connects `provider`'s service account in the dashboard: the
     * provider approves the sign-in with `code`, and its callback returns.
     */
    connectServiceAccount: async (provider: string, code: string) => {
      const started = await adminRequest(serviceAccountPath(provider), {
        body: "{}",
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const { authorizationUrl } = (await started.json()) as {
        authorizationUrl: string;
      };
      const authorization = new URL(authorizationUrl);
      const callback = new URL(
        authorization.searchParams.get("redirect_uri") ?? "",
      );
      callback.searchParams.set("code", code);
      callback.searchParams.set(
        "state",
        authorization.searchParams.get("state") ?? "",
      );
      await adminRequest(callback);
    },
    /** An Admin disconnects `provider`'s service account in the dashboard. */
    disconnectServiceAccount: async (provider: string) => {
      await adminRequest(serviceAccountPath(provider), { method: "DELETE" });
    },
    /** The queue refuses the next wake that the app sends. */
    failNextWake: () => {
      if (!turnQueue) {
        workQueue.rejectNextSend();
        return;
      }
      mswServer.use(
        http.post(
          new RegExp(`^${turnQueue.url.origin}/api/v3/topic/[^/]+$`),
          () => new HttpResponse(null, { status: 400 }),
          { once: true },
        ),
      );
    },
    /**
     * A person mentions Junior in the channel. Slack sends it twice, as
     * `app_mention` and as `message`, with one `ts`. Returns the event id of
     * the `app_mention`.
     */
    mention: async (args: { text: string; ts: string; threadTs?: string }) => {
      const message = slackMessage({
        ...args,
        text: `<@${TEST_BOT_USER_ID}> ${args.text}`,
      });
      const eventId = await postSlackEvent({ ...message, type: "app_mention" });
      await postSlackEvent({
        ...message,
        type: "message",
        channel_type: "channel",
      });
      return { eventId, event: { ...message, type: "app_mention" } };
    },
    /** A person sends Junior a direct message, with no mention. */
    directMessage: async (args: { text: string; ts: string }) =>
      await postSlackEvent({
        ...slackMessage(args),
        channel: TEST_DM_CHANNEL_ID,
        type: "message",
        channel_type: "im",
      }),
    /**
     * The web viewer sends a dashboard message. Each file is uploaded first,
     * as the dashboard does. Without `conversationId`, the message starts a
     * Conversation. Returns the Conversation id.
     */
    webMessage: async (args: {
      text: string;
      conversationId?: string;
      files?: Array<{
        filename: string;
        contentType: string;
        body: string | Uint8Array;
      }>;
    }): Promise<string> => {
      const idempotencyKey = randomUUID();
      const uploadIds: string[] = [];
      for (const file of args.files ?? []) {
        const bytes = Buffer.from(file.body);
        const upload = attachmentUploadSchema.parse(
          await (
            await postJson("/api/conversations/attachment-uploads", {
              bytes: bytes.byteLength,
              contentType: file.contentType,
              conversationId: args.conversationId,
              filename: file.filename,
              idempotencyKey,
            })
          ).json(),
        );
        await webRequest(upload.target.url, {
          method: "PUT",
          headers: upload.target.headers,
          body: bytes,
        });
        uploadIds.push(upload.uploadId);
      }
      const body = {
        idempotencyKey,
        message: args.text,
        uploadIds,
      };
      const response = args.conversationId
        ? await postJson(
            `/api/conversations/${encodeURIComponent(args.conversationId)}/messages`,
            body,
          )
        : await postJson("/api/conversations", body);
      return acceptedConversationMessageSchema.parse(await response.json())
        .conversationId;
    },
    /** The web viewer joins a public root Conversation, as Join does. */
    webJoin: async (conversationId: string) => {
      await webRequest(
        `/api/conversations/${encodeURIComponent(conversationId)}/subscription`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subscribed: true }),
        },
      );
    },
    /** Slack sends any other event, such as `reaction_added`. */
    slackEvent: async (event: Record<string, unknown>) =>
      await postSlackEvent(event),
    /** Slack sends an event again, as it does when the first ack is late. */
    retry: async (event: Record<string, unknown>, eventId: string) => {
      await postSlackEvent(event, { eventId, retryNum: 1 });
    },
    /** A person posts in a thread without a mention. */
    threadMessage: async (args: {
      text: string;
      ts: string;
      threadTs: string;
    }) =>
      await postSlackEvent({
        ...slackMessage(args),
        type: "message",
        channel_type: "channel",
      }),
    /** A person presses a button of Junior's latest card in a thread. */
    pressSlackButton: async (args: { actionId: string; threadTs: string }) => {
      const value = slackApiOutbox
        .messages()
        .filter((call) => call.params["thread_ts"] === slackTs(args.threadTs))
        .flatMap((call) => {
          const blocks = call.params["blocks"];
          const parsed = (
            typeof blocks === "string" ? JSON.parse(blocks) : (blocks ?? [])
          ) as Array<{
            elements?: Array<{ action_id?: string; value?: string }>;
          }>;
          return parsed.flatMap((block) => block.elements ?? []);
        })
        .filter((element) => element.action_id === args.actionId)
        .at(-1)?.value;
      if (!value) throw new Error(`No card in the thread has ${args.actionId}`);
      const response = await deployed.app.request(
        slack.form(
          new URLSearchParams({
            payload: JSON.stringify({
              type: "block_actions",
              team: { id: SLACK_TEAM_ID },
              trigger_id: "trigger-parity",
              user: { id: TEST_USER_ID, team_id: SLACK_TEAM_ID },
              channel: { id: TEST_CHANNEL_ID },
              message: {
                ts: slackTs("card"),
                thread_ts: slackTs(args.threadTs),
              },
              actions: [
                {
                  action_id: args.actionId,
                  action_ts: slackTs("press"),
                  type: "button",
                  value,
                },
              ],
            }),
          }),
        ),
      );
      if (response.status !== 200) {
        throw new Error(`Slack webhook returned ${response.status}`);
      }
    },
    /** A person presses Slack's native stop button in a thread. */
    stopButton: async (args: { eventTs: string; threadTs: string }) =>
      await postSlackEvent({
        type: "agent_session_stopped",
        channel: TEST_CHANNEL_ID,
        event_ts: slackTs(args.eventTs),
        streaming_message_ts: [],
        thread_ts: slackTs(args.threadTs),
        user: TEST_USER_ID,
      }),
    /** A Watch on a provider resource, as `watchEvents` creates it. */
    watch: async (input: CreateWatchInput) =>
      await createWatch(deployed.context, input),
    /** A provider calls a plugin's route, such as its webhook. */
    pluginRoute: async (path: string, body: unknown) => {
      const response = await deployed.app.request(
        new Request(`http://fixture.localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      if (!response.ok) {
        throw new Error(`Plugin route returned ${response.status}`);
      }
    },
    /** A timer Watch that the person set fires on the heartbeat route. */
    timerFires: async (args: { conversationId: string; intent: string }) => {
      await createTimerWatch(deployed.context, {
        conversationId: args.conversationId,
        creator: {
          actor: {
            platform: "slack",
            teamId: SLACK_TEAM_ID,
            userId: TEST_USER_ID,
          },
        },
        toolCallId: randomUUID(),
        afterMs: 0,
        intent: args.intent,
      });
      await heartbeat();
    },
    /**
     * The person's one-off Scheduled automation, which posts to the
     * fixture's channel, comes due on the heartbeat route. A string is an
     * instruction task. Returns its id.
     */
    scheduledRunDue: async (task: string | AutomationTask): Promise<string> => {
      const app = deployed.context;
      const creator = await upsertIdentity(app, app.sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: SLACK_TEAM_ID,
        providerSubjectId: TEST_USER_ID,
      });
      const destination = {
        platform: "slack",
        teamId: SLACK_TEAM_ID,
        channelId: TEST_CHANNEL_ID,
      } as const;
      const dueAtMs = Date.now() - 1000;
      const id = `sched_parity_${randomUUID()}`;
      await saveScheduledAutomation(app, app.sql.db(), {
        id,
        conversationAccess: { audience: "channel", visibility: "public" },
        createdAtMs: dueAtMs,
        createdBy: { slackUserId: TEST_USER_ID },
        creatorIdentityId: creator.id,
        credentialMode: "system",
        destination,
        outcomes: [{ action: "send_message", destination }],
        nextRunAtMs: dueAtMs,
        schedule: { description: "Once", kind: "one_off", timezone: "UTC" },
        status: "active",
        task:
          typeof task === "string"
            ? { kind: "instruction", instruction: task }
            : task,
        updatedAtMs: dueAtMs,
      });
      await heartbeat();
      return id;
    },
    /** An Automation's status, as its dashboard page shows it. */
    automationStatus: async (id: string) =>
      (await readScheduledAutomation(deployed.context.sql.db(), id))?.status,
    /** An Automation's runs, as its dashboard page lists them. */
    automationRuns: async (automationId: string) =>
      await deployed.context.sql
        .db()
        .select({
          status: juniorAutomationRuns.status,
          resultMessageTs: juniorAutomationRuns.resultMessageTs,
          errorMessage: juniorAutomationRuns.errorMessage,
        })
        .from(juniorAutomationRuns)
        .where(eq(juniorAutomationRuns.automationId, automationId)),
    /** The Conversation of each of an Automation's runs. */
    automationRunConversations: async (automationId: string) =>
      (
        await deployed.context.sql
          .db()
          .select({ conversationId: juniorAutomationRuns.conversationId })
          .from(juniorAutomationRuns)
          .where(eq(juniorAutomationRuns.automationId, automationId))
      ).flatMap((row) => (row.conversationId ? [row.conversationId] : [])),
    /**
     * Send inputs that wait together: no Turn starts until `send` finishes,
     * as when they reach a busy worker at once.
     */
    together: async (send: () => Promise<void>) => {
      let open!: () => void;
      corePushGate = new Promise((resolve) => {
        open = resolve;
      });
      workQueue.hold();
      try {
        await send();
      } finally {
        workQueue.release();
        corePushGate = undefined;
        open();
      }
    },
    /**
     * Read a file at a sandbox path from the latest Sandbox, and count the
     * Sandboxes made.
     */
    sandbox: { readFile: sandbox.readFile, created: sandbox.created },
    /** The app's real state store, for a test that makes one call fail. */
    state: deployed.context.state,
    /** Text of each message that Junior posted in a thread, oldest first. */
    slackPosts: (threadTs: string) =>
      slackApiOutbox
        .messages()
        .filter((call) => call.params["thread_ts"] === slackTs(threadTs))
        .map((call) => String(call.params["text"])),
    /** Each message that Junior posted anywhere, oldest first. */
    slackMessages: () =>
      slackApiOutbox.messages().map((call) => ({
        channel: String(call.params["channel"]),
        text: String(call.params["text"]),
      })),
    /** Names of the reactions that Junior added to a message, oldest first. */
    slackReactions: (messageTs: string) =>
      slackApiOutbox
        .reactionAdds()
        .filter((call) => call.params["timestamp"] === slackTs(messageTs))
        .map((call) => String(call.params["name"])),
    /** The reactions that Junior's adds and removals leave on a message. */
    slackReactionsShown: (messageTs: string) => {
      const shown = new Set<string>();
      for (const call of getCapturedSlackApiCalls()) {
        if (call.params["timestamp"] !== slackTs(messageTs)) continue;
        const name = String(call.params["name"]);
        if (call.method === "reactions.add") shown.add(name);
        if (call.method === "reactions.remove") shown.delete(name);
      }
      return [...shown];
    },
    /**
     * The Slack ts of a message that a test names, such as for a raw event.
     * A label's first use sets its time, so naming it early sends it early.
     */
    slackTs,
    /** Give a label an exact Slack ts, such as one far from the clock. */
    pinSlackTs: (label: string, ts: string) => {
      slackTsByLabel.set(label, ts);
    },
    /** The Conversation of a Slack thread in the fixture's channel or DM. */
    conversationId: (
      threadTs: string,
      channel: "channel" | "dm" = "channel",
    ): string => {
      const channelId = channel === "dm" ? TEST_DM_CHANNEL_ID : TEST_CHANNEL_ID;
      return `slack:${channelId}:${slackTs(threadTs)}`;
    },
    /** A Conversation's core Turn inputs, oldest first. */
    turnInputs: async (conversationId: string) =>
      await deployed.context.sql
        .db()
        .select({
          actorIdentityId: juniorTurnInbox.actorIdentityId,
          groupKey: juniorTurnInbox.groupKey,
          payload: juniorTurnInbox.payload,
        })
        .from(juniorTurnInbox)
        .where(eq(juniorTurnInbox.conversationId, conversationId))
        .orderBy(asc(juniorTurnInbox.createdAt)),
    /** A dashboard API request from the web viewer, who sends web messages. */
    webRequest,
    /** A Conversation's stored title and summary. */
    conversationMetadata: async (conversationId: string) =>
      await readConversationMetadata(deployed.context.sql.db(), conversationId),
    /** The stored events of a Conversation, oldest first. */
    events: async (conversationId: string): Promise<ConversationEvent[]> =>
      await deployed.context.sql
        .db()
        .select({
          type: juniorConversationEvents.type,
          payload: juniorConversationEvents.payload,
        })
        .from(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, conversationId))
        .orderBy(asc(juniorConversationEvents.seq)),
  };
}
