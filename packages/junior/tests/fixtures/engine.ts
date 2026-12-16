import type { ArtifactComments } from "@/artifacts/comments";
import * as z from "zod";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ExperimentalFeature } from "@/config/experimental";
import { randomUUID } from "node:crypto";
import { http, HttpResponse } from "msw";
import { onTestFinished, vi } from "vitest";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import type { ThreadWorkQueue } from "@/api";
import { createApp, defineJuniorPlugins } from "@/app";
import { attachmentUploadSchema } from "@/threads/schema/attachment-upload";
import { acceptedThreadMessageSchema } from "@/threads/schema/create";
import { spaceSchema } from "@/spaces/schema/space";
import type { RuntimeLimits } from "@/chat/config";
import {
  createTimerWatch,
  createWatch,
  type CreateWatchInput,
} from "@/chat/events/store";
import { resolveAppPaths } from "@/chat/discovery";
import { buildSystemPrompts } from "@/chat/system-prompt-table";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";
import { watchCoreQueueDelays } from "./core-queue-delays";
import { engineStores } from "./engine-stores";
import { startCoreTurnQueue } from "./core-turn-queue";
import { installGateway } from "./ai-gateway";
import { freeLocalPort } from "./local-port";
import { engineAutomations } from "./engine-automations";
import { engineWorkspaceSnapshots } from "./engine-workspace-snapshots";
import { createInProcessWorkQueue } from "./in-process-work-queue";
import { createLocalSandboxProvider } from "./local-sandbox-provider";
import { executeSandboxEgressRequest } from "@/chat/sandbox/egress/proxy";
import { createPluginTaskDedupe } from "./plugin-task-queue";
import { holdCoreWakes, moveCoreTimesBack } from "./engine-clock";
import { createDashboardRequest } from "./engine-dashboard-api";
import { createEngineHolds } from "./engine-holds";
import {
  createBackgroundTasks,
  describePendingWork,
} from "./engine-pending-work";
import { createLostReplies } from "./engine-lost-replies";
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

const pushSchema = z.object({
  data: z.object({ consumerGroup: z.string(), messageId: z.string() }),
});

export type Engine = "main" | "core";

const ADMIN_EMAIL = "admin@example.com";

export const ENGINES: Engine[] = ["main", "core"];

const SLACK_TEAM_ID = "T123";
const SCHEDULER_SECRET = "parity-scheduler-secret";
const WEB_VIEWER_EMAIL = "alice@example.com";
export const OTHER_WEB_VIEWER_EMAIL = "bob@example.com";
const IDLE_TIMEOUT_MS = 10_000;

export interface ThreadEvent {
  type: string;
  payload: Record<string, unknown>;
}

export async function createEngineFixture({
  allowedBotUserIds,
  allowedDomains,
  cachedPrefixTokens,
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
  allowedBotUserIds?: string[];
  allowedDomains?: string[];
  cachedPrefixTokens?: number;
  dashboardUrl?: string;
  engine: Engine;
  experimental?: Partial<Record<ExperimentalFeature, boolean>>;
  flippable?: true;
  limits?: RuntimeLimits;
  memory?: { disableRecall: boolean; disableExtraction: boolean };
  plugins?: PluginRegistration[];
  referenceFiles?: Record<string, string>;
  skills?: TestSkill[];
}) {
  vi.stubEnv("JUNIOR_SCHEDULER_SECRET", SCHEDULER_SECRET);
  resetSlackApiMockState();
  resetAssistantTitleProjectionForTests();
  mswServer.use(
    http.post("https://slack.com/api/auth.test", () =>
      HttpResponse.json(authTestOk({ userId: TEST_BOT_USER_ID })),
    ),
  );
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
            } else {
              deadRuns.push(running);
            }
            resolve(done);
          },
        },
        run,
      );
      running.then(resolve, reject);
    });
  const model = await installGateway({
    cachedPrefixTokens,
    loseWorker: (returns) => {
      const worker = workers.getStore();
      if (!worker) throw new Error("The lost request ran in no worker");
      worker.lose(returns);
    },
  });
  const workQueue = createInProcessWorkQueue();
  const backgroundTasks = createBackgroundTasks();
  const { errors, tasks: background, track } = backgroundTasks;
  let appWorkQueue: ThreadWorkQueue | undefined;
  const runsCoreQueue =
    engine === "core" || flippable === true || cachedPrefixTokens !== undefined;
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
    queue: {
      apiUrl: runsCoreQueue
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
  let corePushGate: Promise<void> | undefined;
  const holds = createEngineHolds({ core: engine === "core" });
  const lostReplies = createLostReplies({
    core: engine === "core",
    loseWorker: lostWorkers.loseWorker,
  });
  const turnQueue = await startCoreTurnQueue(deployed.context, {
    run: runsCoreQueue,
    cacheWarmups: cachedPrefixTokens !== undefined,
    fetch: (request) =>
      runAsWorker(new Response(null, { status: 200 }), async () => {
        await corePushGate;
        return await holds.push(request, () =>
          lostReplies.push(request, async () => {
            const pushed = pushSchema.parse(await request.clone().json());
            const response = await deployed.app.request(request);
            if (response.status >= 500) {
              await coreDelays?.pushFailed(pushed.data);
            }
            return response;
          }),
        );
      }),
    track: (push, request) =>
      track(push, `core push ${new URL(request.url).pathname}`),
  });
  const coreWakes = holdCoreWakes(turnQueue?.url.origin);
  const coreDelays =
    turnQueue && watchCoreQueueDelays(turnQueue, { ignore: coreWakes.isHeld });
  onTestFinished(() => coreDelays?.stop());
  const settle = async () => {
    while (workQueue.pending().length > 0 || background.size > 0) {
      while (workQueue.startDelayedDelivery());
      await Promise.allSettled([...workQueue.pending(), ...background]);
    }
  };
  onTestFinished(async () => {
    model.releaseHeld();
    model.failLostRequests();
    lostWorkers.failWaits();
    for (const run of deadRuns.splice(0)) track(run, "dead worker run");
    workQueue.close();
    await settle();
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
    user?: string | undefined;
  }) => ({
    user: args.user ?? TEST_USER_ID,
    text: args.text,
    channel: TEST_CHANNEL_ID,
    ts: slackTs(args.ts),
    event_ts: slackTs(args.ts),
    ...(args.threadTs ? { thread_ts: slackTs(args.threadTs) } : undefined),
  });

  const drain = async (): Promise<void> => {
    const startedAtMs = Date.now();
    for (;;) {
      const pending = [...workQueue.running(), ...background];
      if (pending.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const idle = workQueue.running().length === 0 && background.size === 0;
        if (idle && coreDelays?.hasRetries()) {
          await coreDelays.retryNow();
          continue;
        }
        const coreWakeDueAtMs = coreDelays?.dueAtMs() ?? 0;
        if (idle && Date.now() >= coreWakeDueAtMs) break;
        if (idle) {
          await new Promise((resolve) =>
            setTimeout(resolve, coreWakeDueAtMs - Date.now() + 50),
          );
        }
        continue;
      }
      if (background.size === 0 && workQueue.startDelayedDelivery()) continue;
      const deadline =
        Math.max(
          startedAtMs,
          workQueue.latestStartAtMs(),
          coreDelays?.dueAtMs() ?? 0,
          model.lastPromptAtMs(),
        ) + IDLE_TIMEOUT_MS;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        const pending = describePendingWork({
          background: backgroundTasks,
          coreDelays,
          workQueue,
        });
        throw new Error(
          `Not idle within ${IDLE_TIMEOUT_MS / 1000} seconds. Pending: ${pending}`,
        );
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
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

  const advanceTime = async (seconds: number) => {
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
    advanceTime,
    heartbeat,
    loseWorker: lostWorkers.loseWorker,
    loseNextReplySend: lostReplies.loseNextReplySend,
    flipEngine: () => {
      if (!turnQueue) throw new Error("flipEngine needs `flippable`");
      const config = deployed.context.config;
      config.turnEngine = config.turnEngine === "core" ? "main" : "core";
    },
    turnOffCacheWarming: () => {
      deployed.context.config.cacheWarmingEnabled = false;
    },
    wakesRetriedByQueue: () => coreDelays?.failedPushes() ?? 0,
    coreQueueRetries: () => coreDelays?.retries() ?? 0,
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
    dashboardRequest,
    request: async (path: string, init?: RequestInit) =>
      await deployed.app.request(path, init),
    mcpClient: async (email: string) => {
      const token = await connectMcpClient(deployed.app, email);
      return (name: string, args: Record<string, unknown> = {}) =>
        callMcpTool(deployed.app, token, name, args);
    },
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
    disconnectServiceAccount: async (provider: string) => {
      await adminRequest(serviceAccountPath(provider), { method: "DELETE" });
    },
    home: paths?.home,
    deploySkill: async (skill: TestSkill) => {
      const root = paths?.skillRoots[0];
      if (!root) throw new Error("deploySkill needs `skills`");
      await writeTestSkill(root, skill);
      delete deployed.context.skillDiscovery.entry;
    },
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
    mention: async (args: {
      text: string;
      ts: string;
      threadTs?: string;
      actionToken?: string;
      user?: string;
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
    webMessage: async (args: {
      text: string;
      conversationId?: string;
      viewerEmail?: string;
      artifactComments?: ArtifactComments;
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
                threadId: args.conversationId,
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
        ...(args.artifactComments
          ? { artifactComments: args.artifactComments }
          : undefined),
      };
      const response = args.conversationId
        ? await postJson(
            `/api/threads/${encodeURIComponent(args.conversationId)}/messages`,
            body,
            args.viewerEmail,
          )
        : await postJson("/api/threads", body, args.viewerEmail);
      return acceptedThreadMessageSchema.parse(await response.json()).threadId;
    },
    createLead: async (args: { name: string }) => {
      const space = spaceSchema.parse(
        await (
          await postJson("/api/spaces", { name: args.name, kind: "lead" })
        ).json(),
      );
      return { spaceId: space.id, leadId: space.rootThreadId };
    },
    webJoin: async (threadId: string, viewerEmail?: string) => {
      await webRequest(
        `/api/threads/${encodeURIComponent(threadId)}/participants/me`,
        { method: "PUT" },
        viewerEmail,
      );
    },
    slackEvent: async (event: Record<string, unknown>) =>
      await postSlackEvent(event),
    retry: async (event: Record<string, unknown>, eventId: string) => {
      await postSlackEvent(event, { eventId, retryNum: 1 });
    },
    threadMessage: async (args: {
      text: string;
      ts: string;
      threadTs: string;
      user?: string;
      actionToken?: string;
      files?: Array<Record<string, unknown>>;
    }) =>
      await postSlackEvent({
        ...slackMessage(args),
        ...(args.actionToken ? { action_token: args.actionToken } : undefined),
        ...(args.files ? { files: args.files } : undefined),
        type: "message",
        channel_type: "channel",
      }),
    appMessage: (args: { text: string; ts: string }) =>
      slackHistory.appMessage({ text: args.text, ts: slackTs(args.ts) }),
    ...slackButtons,
    linkSlackUser: async () => {
      await linkSlackUser(deployed.context, WEB_VIEWER_EMAIL, TEST_USER_ID);
    },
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
    watch: async (input: CreateWatchInput) =>
      await createWatch(deployed.context, input),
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
    ...engineWorkspaceSnapshots({
      app: deployed.context,
      queue: () => appWorkQueue,
    }),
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
    settleNewWork: async (send: () => Promise<unknown>) => {
      const before = new Set([...workQueue.started(), ...background]);
      await send();
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const started = [...workQueue.started(), ...background].filter(
          (work) => !before.has(work),
        );
        if (started.length === 0) break;
        await Promise.allSettled(started);
      }
    },
    wakesWait: holds.wakes,
    postsWait: holds.posts,
    sandbox: {
      readFile: sandbox.readFile,
      removePath: sandbox.removePath,
      created: sandbox.created,
      resumed: sandbox.resumed,
      failNextCreate: sandbox.failNextCreate,
      failResumes: sandbox.failResumes,
      stopped: sandbox.stopped,
    },
    state: deployed.context.state,
    attachmentStorage: deployed.context.attachmentStorage,
    slackPosts: (threadTs: string) =>
      slackApiOutbox
        .messages()
        .filter((call) => call.params["thread_ts"] === slackTs(threadTs))
        .map((call) => String(call.params["text"])),
    slackMessages: () =>
      slackApiOutbox.messages().map((call) => ({
        channel: String(call.params["channel"]),
        text: String(call.params["text"]),
      })),
    slackReactions: (messageTs: string) =>
      slackApiOutbox
        .reactionAdds()
        .filter((call) => call.params["timestamp"] === slackTs(messageTs))
        .map((call) => String(call.params["name"])),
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
    slackTs,
    pinSlackTs: slackTsLabels.pin,
    conversationId: (
      threadTs: string,
      channel: "channel" | "dm" = "channel",
    ): string => {
      const channelId = channel === "dm" ? TEST_DM_CHANNEL_ID : TEST_CHANNEL_ID;
      return `slack:${channelId}:${slackTs(threadTs)}`;
    },
    webRequest,
    ...engineStores(deployed.context),
  };
}
