// One Junior app for one parity test, on the Turn engine that it names. The
// test sends input only as signed Slack webhooks or dashboard API requests,
// and reads only what people see: Slack posts and the Conversation's events.
// Only `drain()` differs: main runs Turns from the in-process work queue, and
// core runs them from the local Vercel Queues server.
import * as z from "zod";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ExperimentalFeature } from "@/config/experimental";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { expect, onTestFinished, vi } from "vitest";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import type { ConversationWorkQueue } from "@/api";
import { createApp, defineJuniorPlugins } from "@/app";
import { attachmentUploadSchema } from "@/conversations/schema/attachment-upload";
import { acceptedConversationMessageSchema } from "@/conversations/schema/create";
import { spaceSchema } from "@/spaces/schema/space";
import type { RuntimeLimits } from "@/chat/config";
import { readConversationMetadata } from "@/conversations/metadata/store";
import {
  createTimerWatch,
  createWatch,
  type CreateWatchInput,
} from "@/chat/events/store";
import { resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorTurnInbox,
} from "@/db/schema";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";
import { watchCoreQueueDelays } from "./core-queue-delays";
import { readUnindexedEventTypes } from "./event-search";
import { startCoreTurnQueue } from "./core-turn-queue";
import { installGateway } from "./ai-gateway";
import { freeLocalPort } from "./local-port";
import { engineAutomations } from "./engine-automations";
import { createInProcessWorkQueue } from "./in-process-work-queue";
import { createLocalSandboxProvider } from "./local-sandbox-provider";
import { executeSandboxEgressRequest } from "@/chat/sandbox/egress/proxy";
import { createPluginTaskDedupe } from "./plugin-task-queue";
import { holdCoreWakes, moveCoreTimesBack } from "./engine-clock";
import { createDashboardRequest } from "./engine-dashboard-api";
import { createEngineHolds } from "./engine-holds";
import { createLostWorkers, type FixtureWorker } from "./engine-lost-workers";
import { createSlackButtons } from "./engine-slack-buttons";
import { createSlackHistory } from "./engine-slack-history";
import { testAppPaths, writeTestSkill, type TestSkill } from "./skill-dirs";
import { slackApiOutbox } from "./slack-api-outbox";
import { linkSlackUser } from "./slack-user";
import {
  callMcpTool,
  connectMcpClient,
  createCookieSignInDashboardApp,
} from "./mcp-http";
import { createSlackTsLabels } from "./slack-ts-labels";
import { resetAssistantTitleProjectionForTests } from "@/chat/slack/assistant-thread/title";
import { authTestOk } from "./slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "./slack/factories/ids";
import { createSlackWebhookTestClient } from "./slack/webhook-client";

// The CloudEvent body of a push from core's local queue server.
const pushSchema = z.object({
  data: z.object({ consumerGroup: z.string(), messageId: z.string() }),
});

export type Engine = "main" | "core";

const ADMIN_EMAIL = "admin@example.com";

/** The engines that each parity test runs on. */
export const ENGINES: Engine[] = ["main", "core"];

const SLACK_TEAM_ID = "T123";
const SCHEDULER_SECRET = "parity-scheduler-secret";
const WEB_VIEWER_EMAIL = "alice@example.com";
/** A second web viewer, so a test can have two Actors. */
export const OTHER_WEB_VIEWER_EMAIL = "bob@example.com";
// A drain that is not idle by then fails, so a stuck Turn fails its test.
const IDLE_TIMEOUT_MS = 10_000;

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
  allowedBotUserIds,
  allowedDomains,
  dashboardUrl,
  engine,
  experimental,
  flippable,
  limits,
  memory = { disableRecall: true, disableExtraction: true },
  plugins,
  referenceFiles,
  skills,
}: {
  /** Other Slack apps' bot users whose messages get a Turn. */
  allowedBotUserIds?: string[];
  /** Only Slack authors with a verified email on these domains get a Turn. */
  allowedDomains?: string[];
  /**
   * Where the dashboard is served, so Junior builds dashboard links. Its
   * only routes are the authenticated ones, such as MCP consent, with the
   * cookie sign-in of `mcp-http.ts`. Not with `plugins`.
   */
  dashboardUrl?: string;
  engine: Engine;
  /** Experimental features to turn on, such as `passive-routing`. */
  experimental?: Partial<Record<ExperimentalFeature, boolean>>;
  /**
   * Runs core's queue on main too, so `flipEngine` can switch the engine
   * that new inputs go to while the other engine's work runs on.
   */
  flippable?: true;
  limits?: RuntimeLimits;
  /**
   * Memory settings. Recall and extraction are off by default, because they
   * call the model on their own.
   */
  memory?: { disableRecall: boolean; disableExtraction: boolean };
  plugins?: PluginRegistration[];
  /** Reference documents in the app's home, by file name. */
  referenceFiles?: Record<string, string>;
  /** Skills that the app's skill directory holds, besides the built-in ones. */
  skills?: TestSkill[];
}) {
  vi.stubEnv("JUNIOR_SCHEDULER_SECRET", SCHEDULER_SECRET);
  // The last test's teardown lets its held Turns finish after the Slack mock
  // reset, so their posts would count here.
  resetSlackApiMockState();
  // A process titles each assistant thread once, and every case starts at
  // one clock time, so a fixture starts as a new process: no titles set.
  resetAssistantTitleProjectionForTests();
  mswServer.use(
    http.post("https://slack.com/api/auth.test", () =>
      HttpResponse.json(authTestOk({ userId: TEST_BOT_USER_ID })),
    ),
  );
  // A worker dies at a `lostWorker` model request: its delivery ends with
  // `done`, as a killed process's message, and its run never comes back,
  // unless it only stalled: then its run goes on when `returns` resolves.
  const workers = new AsyncLocalStorage<FixtureWorker>();
  const deadRuns: Promise<unknown>[] = [];
  const lostWorkers = createLostWorkers(workers);
  const runAsWorker = <T>(done: T, run: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const running: Promise<T> = workers.run(
        {
          lose: (returns) => {
            if (returns) {
              void returns.then(() => track(running, "stalled worker run"));
            } else deadRuns.push(running);
            resolve(done);
          },
        },
        run,
      );
      running.then(resolve, reject);
    });
  const model = await installGateway({
    loseWorker: (returns) => {
      const worker = workers.getStore();
      if (!worker) throw new Error("The lost request ran in no worker");
      worker.lose(returns);
    },
  });
  const workQueue = createInProcessWorkQueue();
  const background = new Set<Promise<unknown>>();
  // What each background task is, so a drain that is not idle can name it.
  const backgroundLabels = new WeakMap<Promise<unknown>, string>();
  const errors: unknown[] = [];
  const track = (task: Promise<unknown>, label: string) => {
    const tracked = task.catch((error: unknown) => {
      errors.push(error);
    });
    background.add(tracked);
    backgroundLabels.set(tracked, label);
    void tracked.finally(() => background.delete(tracked));
    const t0 = Date.now();
    if ((expect.getState().currentTestName?.includes("step facts"))) void tracked.finally(() => console.error(`${Date.now() % 100000} TASK_DEBUG ${label} ${Date.now() - t0}ms`));
  };
  let appWorkQueue: ConversationWorkQueue | undefined;
  // Sandboxes are temp directories on this host, on both engines. Their
  // credentialed requests go through the app's sandbox egress.
  let egressApp: Parameters<typeof executeSandboxEgressRequest>[0] | undefined;
  const sandbox = createLocalSandboxProvider({
    egress: async (request) => {
      if (!egressApp) throw new Error("The app is not deployed yet");
      return await executeSandboxEgressRequest(egressApp, request);
    },
  });
  const paths =
    skills || referenceFiles
      ? await testAppPaths({ skills, referenceFiles })
      : undefined;
  const deployed = await createApp({
    allowedDomains,
    paths,
    ...(dashboardUrl
      ? {
          build: {
            botName: "junior",
            botSlackName: "junior",
            createDashboardApp: createCookieSignInDashboardApp,
            pluginRuntimeRegistrations: [],
            systemPrompts: await buildSystemPrompts(
              [],
              { name: "junior", slackUserName: "junior" },
              resolveAppPaths().home,
            ),
          },
          dashboard: { baseURL: dashboardUrl },
        }
      : undefined),
    turnEngine: engine,
    slack: { allowedBotUserIds },
    experimental,
    // Core's Turn queue is a local queue server on this port.
    queue: {
      apiUrl:
        engine === "core" || flippable
          ? `http://127.0.0.1:${await freeLocalPort()}`
          : undefined,
    },
    memory,
    limits,
    sandbox: { provider: sandbox },
    plugins: plugins && defineJuniorPlugins(plugins),
    conversationWorkQueue: (consume) =>
      (appWorkQueue = workQueue.connect((message, delivery) =>
        runAsWorker(undefined, () => consume(message, delivery)),
      )),
    // A core Turn's end tasks can run twice for one Turn, and the queue
    // drops the second send of each task, as the real sender keys it.
    pluginTaskQueue: (consume) => {
      const firstSend = createPluginTaskDedupe();
      return {
        send: async (message, options) => {
          if (firstSend(message, options)) {
            track(consume(message), `task ${message.plugin}/${message.name}`);
          }
        },
      };
    },
    backgroundCompactionQueue: (consume) => ({
      send: async (message) => track(consume(message), "compaction"),
    }),
    waitUntil: (task) =>
      track(typeof task === "function" ? task() : task, "waitUntil"),
  });
  egressApp = deployed.context;
  // While set, core's queue holds its pushes, as main's queue holds its
  // deliveries, so inputs that arrive meanwhile wait together.
  let corePushGate: Promise<void> | undefined;
  const holds = createEngineHolds({ core: engine === "core" });
  const turnQueue = await startCoreTurnQueue(deployed.context, {
    run: engine === "core" || flippable === true,
    // A dead worker's push gets no retry: the sweep finds its Turn.
    // A push whose handler threw holds its message until the lease ends,
    // and the real queue then redelivers it, so the drain brings it back.
    fetch: (request) =>
      runAsWorker(new Response(null, { status: 200 }), async () => {
        await corePushGate;
        return await holds.push(request, async () => {
          const pushed = pushSchema.parse(await request.clone().json());
          const response = await deployed.app.request(request);
          if (response.status >= 500) {
            await coreDelays?.pushFailed(pushed.data);
          }
          return response;
        });
      }),
    track: (push, request) =>
      track(push, `core push ${new URL(request.url).pathname}`),
  });
  const coreWakes = holdCoreWakes(turnQueue?.url.origin);
  // Core's queue server holds other delayed wakes, such as a retry's, unseen.
  const coreDelays =
    turnQueue && watchCoreQueueDelays(turnQueue, { ignore: coreWakes.isHeld });
  onTestFinished(() => coreDelays?.stop());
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
    // A dead worker's run ends before the queue server closes, so the queue
    // SDK's lease extension of its core push stops with it.
    model.failLostRequests();
    lostWorkers.failWaits();
    for (const run of deadRuns.splice(0)) track(run, "dead worker run");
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
  let externallyShared = false;
  const slackTsLabels = createSlackTsLabels();
  const slackTs = slackTsLabels.ts;

  const slackHistory = createSlackHistory();
  const slackButtons = createSlackButtons({
    request: (request) => deployed.app.request(request),
    slack,
    slackTeamId: SLACK_TEAM_ID,
    slackTs,
  });

  const postSlackEvent = async (
    event: Record<string, unknown>,
    delivery: { eventId?: string; retryNum?: number } = {},
  ): Promise<string> => {
    slackHistory.record(event);
    eventSequence += 1;
    const eventId = delivery.eventId ?? `EvPARITY${eventSequence}`;
    const signed = slack.event({
      token: "test-token",
      team_id: SLACK_TEAM_ID,
      api_app_id: "A_TEST",
      type: "event_callback",
      event_id: eventId,
      event_time: Math.floor(Date.now() / 1000),
      ...(externallyShared ? { is_ext_shared_channel: true } : undefined),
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
    /** The author's Slack user id; the test user when unset. */
    user?: string | undefined;
  }) => ({
    user: args.user ?? TEST_USER_ID,
    text: args.text,
    channel: TEST_CHANNEL_ID,
    ts: slackTs(args.ts),
    event_ts: slackTs(args.ts),
    ...(args.threadTs ? { thread_ts: slackTs(args.threadTs) } : undefined),
  });

  // What a drain still waits for, so its timeout names the stuck work.
  const describePending = () => {
    const started = new Set(workQueue.started());
    const deliveries = workQueue.running();
    const runningCount = deliveries.filter((each) => started.has(each)).length;
    const labels = [...background].map(
      (each) => backgroundLabels.get(each) ?? "unlabeled",
    );
    const coreDueAtMs = coreDelays?.dueAtMs() ?? 0;
    return [
      `deliveries: ${runningCount} running, ${deliveries.length - runningCount} waiting for their delay`,
      `background: ${labels.join(", ") || "none"}`,
      ...(coreDueAtMs > 0
        ? [
            `core queue: last delayed send due ${coreDueAtMs - Date.now()}ms from now`,
          ]
        : []),
      ...(coreDelays?.hasRetries() ? ["core queue: retries waiting"] : []),
    ].join("; ");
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
        if (idle && coreDelays?.hasRetries()) {
          await coreDelays.retryNow();
          continue;
        }
        const coreWakeDueAtMs = coreDelays?.dueAtMs() ?? 0;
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
        Math.max(
          startedAtMs,
          workQueue.latestStartAtMs(),
          coreDelays?.dueAtMs() ?? 0,
        ) + IDLE_TIMEOUT_MS;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(
          `Not idle within ${IDLE_TIMEOUT_MS / 1000} seconds. Pending: ${describePending()}`,
        );
      }
      if ((expect.getState().currentTestName?.includes("step facts")) && Date.now() - startedAtMs > 2000) {
        console.error(
          `${Date.now() % 100000} DRAIN_DEBUG ${Date.now() - startedAtMs}ms ${describePending()}`,
        );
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
          timer = setTimeout(resolve, expect.getState().currentTestName?.includes("step facts") ? Math.min(remainingMs, 1000) : remainingMs);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    if ((expect.getState().currentTestName?.includes("step facts"))) console.error(`${Date.now() % 100000} DRAIN_DONE ${engine} ${Date.now() - startedAtMs}ms`);
    const unexpected = model.takeUnexpected();
    if (unexpected.length > 0) {
      throw new Error(`The model got no reply for: ${unexpected.join(", ")}`);
    }
    const failed = [...workQueue.takeErrors(), ...errors.splice(0)];
    if (failed.length > 0) {
      throw new AggregateError(failed, "Background work failed");
    }
  };

  // Time passes: `Date` moves forward, and core's times move back. Main's
  // wakes and core's held wakes that are now due start.
  const advanceTime = async (seconds: number) => {
    // The sends of running work reach the queue first.
    while (background.size > 0) {
      await Promise.allSettled(background);
    }
    installTestClock().set(Date.now() + seconds * 1000);
    await moveCoreTimesBack(deployed.context, seconds);
    workQueue.startDueDeliveries();
    await coreWakes.sendDue();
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

  const dashboardRequest = createDashboardRequest({
    app: deployed.context,
    conversationWorkQueue: appWorkQueue,
    waitUntil: (task) =>
      track(typeof task === "function" ? task() : task, "waitUntil"),
  });
  const webRequest = async (
    path: string,
    init: RequestInit,
    viewerEmail = WEB_VIEWER_EMAIL,
  ) => await dashboardRequest(viewerEmail, path, init);
  const postJson = async (
    path: string,
    body: unknown,
    viewerEmail = WEB_VIEWER_EMAIL,
  ) =>
    await webRequest(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      viewerEmail,
    );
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
    /** The worker that runs the caller, such as a plugin hook, dies here. */
    loseWorker: lostWorkers.loseWorker,
    /**
     * The deploy flips `JUNIOR_TURN_ENGINE`: new inputs go to the other
     * engine, and work that the old one has runs on, as queue sends stay on
     * the deployment that sent them. Needs `flippable` on main.
     */
    flipEngine: () => {
      if (!turnQueue) throw new Error("flipEngine needs `flippable`");
      const config = deployed.context.config;
      config.turnEngine = config.turnEngine === "core" ? "main" : "core";
    },
    /**
     * How many core wakes threw, so the real queue delivers them again only
     * after their visibility timeout. A main delivery that throws fails
     * `drain()` instead.
     */
    wakesRetriedByQueue: () => coreDelays?.failedPushes() ?? 0,
    /**
     * How many core queue deliveries a consumer handed back to retry, such
     * as a Turn-end step that ran before what it reads was written.
     */
    coreQueueRetries: () => coreDelays?.retries() ?? 0,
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
     * The person with `email` connects an MCP client over OAuth, with every
     * scope. Calls each tool as them. Needs `dashboardUrl` at the MCP origin.
     */
    mcpClient: async (email: string) => {
      const token = await connectMcpClient(deployed.app, email);
      return (name: string, args: Record<string, unknown> = {}) =>
        callMcpTool(deployed.app, token, name, args);
    },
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
    /** The app's home, where a deploy changes `SOUL.md` and `WORLD.md`. */
    home: paths?.home,
    /** A deploy adds `skill`, so the next instance discovers it. */
    deploySkill: async (skill: TestSkill) => {
      const root = paths?.skillRoots[0];
      if (!root) throw new Error("deploySkill needs `skills`");
      await writeTestSkill(root, skill);
      delete deployed.context.skillDiscovery.entry;
    },
    /** The configured engine's queue refuses the next wake the app sends. */
    failNextWake: () => {
      if (!turnQueue || deployed.context.config.turnEngine === "main") {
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
    mention: async (args: {
      text: string;
      ts: string;
      threadTs?: string;
      /** The `action_token` that Slack gives this interaction. */
      actionToken?: string;
    }) => {
      const message = {
        ...slackMessage({
          ...args,
          text: `<@${TEST_BOT_USER_ID}> ${args.text}`,
        }),
        ...(args.actionToken ? { action_token: args.actionToken } : undefined),
      };
      const eventId = await postSlackEvent({ ...message, type: "app_mention" });
      await postSlackEvent({
        ...message,
        type: "message",
        channel_type: "channel",
      });
      return { eventId, event: { ...message, type: "app_mention" } };
    },
    /**
     * A person sends Junior a direct message, with no mention. With
     * `threadTs`, it is a reply in that DM thread, as in an assistant thread.
     */
    directMessage: async (args: {
      text: string;
      ts: string;
      threadTs?: string;
    }) =>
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
      /** The viewer who sends it; `WEB_VIEWER_EMAIL` when unset. */
      viewerEmail?: string;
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
            await postJson(
              "/api/attachment-uploads",
              {
                bytes: bytes.byteLength,
                contentType: file.contentType,
                conversationId: args.conversationId,
                filename: file.filename,
                idempotencyKey,
              },
              args.viewerEmail,
            )
          ).json(),
        );
        await webRequest(
          upload.target.url,
          { method: "PUT", headers: upload.target.headers, body: bytes },
          args.viewerEmail,
        );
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
            args.viewerEmail,
          )
        : await postJson("/api/conversations", body, args.viewerEmail);
      return acceptedConversationMessageSchema.parse(await response.json())
        .conversationId;
    },
    /**
     * The web viewer creates a Space, so they are its member, and its root
     * becomes a Lead. Nothing in the product creates a Lead yet, so the row
     * changes as an operator's would.
     */
    createLead: async (args: { name: string }) => {
      const space = spaceSchema.parse(
        await (await postJson("/api/spaces", { name: args.name })).json(),
      );
      await deployed.context.sql
        .db()
        .update(juniorConversations)
        .set({ kind: "lead" })
        .where(
          eq(juniorConversations.conversationId, space.rootConversationId),
        );
      return { spaceId: space.id, leadId: space.rootConversationId };
    },
    /** The web viewer joins a public root Conversation, as Join does. */
    webJoin: async (conversationId: string, viewerEmail?: string) => {
      await webRequest(
        `/api/conversations/${encodeURIComponent(conversationId)}/participants/me`,
        { method: "PUT" },
        viewerEmail,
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
      user?: string;
      /** The `action_token` that Slack gives this interaction. */
      actionToken?: string;
      /** The Slack files of the message, as Slack sends them. */
      files?: Array<Record<string, unknown>>;
    }) =>
      await postSlackEvent({
        ...slackMessage(args),
        ...(args.actionToken ? { action_token: args.actionToken } : undefined),
        ...(args.files ? { files: args.files } : undefined),
        type: "message",
        channel_type: "channel",
      }),
    /** Another app posts `text` in the channel, with no event to Junior. */
    appMessage: (args: { text: string; ts: string }) =>
      slackHistory.appMessage({ text: args.text, ts: slackTs(args.ts) }),
    ...slackButtons,
    /** The Slack test user signs in to the dashboard as the web viewer. */
    linkSlackUser: async () => {
      await linkSlackUser(deployed.context, WEB_VIEWER_EMAIL, TEST_USER_ID);
    },
    /** A person presses Slack's native stop button in a thread. */
    /** The test channel is now shared with another organization. */
    shareChannelExternally: () => {
      externallyShared = true;
    },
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
    ...engineAutomations({
      app: deployed.context,
      heartbeat,
      slackTeamId: SLACK_TEAM_ID,
    }),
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
     * Runs `send`, then waits for the work that it starts, while work that
     * was running before, such as a Turn at a held model request, goes on.
     */
    settleNewWork: async (send: () => Promise<unknown>) => {
      const before = new Set([...workQueue.started(), ...background]);
      await send();
      for (;;) {
        // Let work that a finished delivery started reach a queue. A wake
        // that waits for its delay is not work yet.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const started = [...workQueue.started(), ...background].filter(
          (work) => !before.has(work),
        );
        if (started.length === 0) break;
        await Promise.allSettled(started);
      }
    },
    /** Core's Turn wakes wait while `send` runs and the passive route runs. */
    wakesWait: holds.wakes,
    /** Junior's Slack posts wait while `send` runs and the route runs. */
    postsWait: holds.posts,
    /**
     * Read or delete a path of the latest Sandbox, and count the Sandboxes
     * made and the sessions stopped.
     */
    sandbox: {
      readFile: sandbox.readFile,
      removePath: sandbox.removePath,
      created: sandbox.created,
      stopped: sandbox.stopped,
    },
    /** The app's real state store, for a test that makes one call fail. */
    state: deployed.context.state,
    /** The app's real attachment storage, for a test that fails a write. */
    attachmentStorage: deployed.context.attachmentStorage,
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
    pinSlackTs: slackTsLabels.pin,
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
          turnId: juniorTurnInbox.turnId,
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
    /** Types of a Conversation's searchable events that have no lexemes. */
    unindexedEvents: (conversationId: string) =>
      readUnindexedEventTypes(deployed.context.sql.db(), conversationId),
  };
}
