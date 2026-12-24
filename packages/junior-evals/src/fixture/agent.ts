import { randomUUID } from "node:crypto";
import { type HarnessRun } from "vitest-evals/harness";
import { createApp, type JuniorAppOptions } from "@/app";
import { startQuickQuestionResponseSchema } from "@/api/schema";
import { ACP_THREAD_PREFIX, isAcpThreadId } from "@/threads/acp-thread-id";
import { createThreadId } from "@/threads/actions/web-input";
import { findUserByEmail } from "@/chat/identities/viewer";
import { slackAvatarSavedKey } from "@/chat/slack/avatar";
import { readCapturedSlackApiCalls } from "@junior-tests/msw/captured-slack-api-calls";
import { runEvalWork } from "../eval-work";
import { completeAuthorization, forgetAuthorizations } from "./auth";
import { installBlobMock } from "./blob";
import { coreQueueApiUrl, startEvalCoreQueue } from "./core-queue";
import { installGatewayObserver } from "./gateway";
import {
  createSpace,
  createViewerApi,
  jsonRequest,
  postAcpMessage,
  postWebMessage,
  readThreadSpace,
  createLeadThread,
} from "./dashboard-requests";
import { fixtureId } from "./ids";
import { actOnWebInboxItem } from "./inbox";
import { automationRequest, isAutomationInput } from "./automation-request";
import { installWebReplay } from "./web";
import type { CallOptions, Thread, RunAgent, TurnProgress } from "./call";
import type {
  AutomationInput,
  HistoryReply,
  Input,
  MentionInput,
  MessageInput,
  InboxItemActionInput,
  ThreadMessageInput,
} from "./inputs";
import {
  hasHistory,
  loadHistory,
  OTHER_WEB_VIEWER_EMAIL,
  WEB_VIEWER_EMAIL,
  webViewerActor,
  type LoadedThread,
} from "./history";
import type { VisibleMessage } from "./judge";
import { createPluginTaskDedupe } from "@junior-tests/fixtures/plugin-task-queue";
import {
  BEFORE_FIRST_EVENT,
  combinedRun,
  readAuthorizationPrompt,
  readCallEvents,
  readFailedCallRun,
  type ReportCall,
  readThreadDetail,
  readWatchIds,
  participantSlackUserIds,
  slackCallReplies,
  slackThreadEffects,
  toHarnessRun,
  type FixtureUsage,
  type Reply,
} from "./results";
import {
  DEFAULT_SLACK_AUTHOR,
  forwardedMessage,
  installSlackMock,
  isAppMention,
  postSlackAssistantThreadStarted,
  postSlackAppHomeUnlink,
  postSlackMessageEvent,
  slackAuthorEmail,
  SLACK_APP,
  SLACK_APP_BOT_ID,
  SLACK_BOT_USER_ID,
  SLACK_TEAM_ID,
} from "./slack";

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const INPUT_SETTLE_MS = 1_500;

export interface FixtureTestContext {
  idleTimeoutMs?: number | undefined;
  task: {
    fullName: string;
    meta: {
      harness?: { name: string; run: HarnessRun };
    };
  };
}

type AutomationThread = { threadId: string; surface: "automation" };

type ThreadRecord = (LoadedThread | AutomationThread) & {
  idempotencyKey: string;
  started: boolean;
  lastSeq: number;
  viewerEmail: string;
  visibleMessages: VisibleMessage[];
};

export interface FixtureAgent {
  close(): Promise<void>;
  redeploy(options: JuniorAppOptions): Promise<void>;
  run: RunAgent;
  optInToContextDistillation(): Promise<void>;
  createOtherSpace(name: string): Promise<{ id: string }>;
  readThreadSpace(
    threadId: string,
  ): Promise<{ id: string; name: string } | null>;
}

export async function createFixtureAgent(
  options: JuniorAppOptions,
  context: FixtureTestContext,
): Promise<FixtureAgent> {
  const idleTimeoutMs = context.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const background = new Set<Promise<unknown>>();
  const backgroundErrors: unknown[] = [];
  const track = (task: Promise<unknown>) => {
    const tracked = task.catch((error: unknown) => {
      backgroundErrors.push(error);
    });
    background.add(tracked);
    void tracked.finally(() => background.delete(tracked));
  };
  const slack = installSlackMock(context.task.fullName);
  const gateway = installGatewayObserver();
  const blob = await installBlobMock();
  installWebReplay();
  const queueApiUrl = await coreQueueApiUrl();
  const firstPluginTaskSend = createPluginTaskDedupe();
  const deploy = async (appOptions: JuniorAppOptions) => {
    const deployed = await createApp({
      ...appOptions,
      limits: { ...appOptions.limits, eventWaitMs: 0 },
      queue: { ...appOptions.queue, apiUrl: queueApiUrl },
      pluginTaskQueue: (consume) => ({
        send: async (message, sendOptions) => {
          if (firstPluginTaskSend(message, sendOptions)) {
            track(consume(message));
          }
        },
      }),
      backgroundCompactionQueue: (consume) => ({
        send: async (message) => track(consume(message)),
      }),
      waitUntil: (task) => track(typeof task === "function" ? task() : task),
    });
    return {
      app: deployed.app,
      appContext: deployed.context,
      api: createViewerApi(deployed.context),
    };
  };
  let { app, api, appContext } = await deploy(options);
  const coreQueue = await startEvalCoreQueue(appContext, {
    fetch: async (request) => await app.request(request),
    track,
  });
  const workThreadIds = () => coreQueue.wokenThreadIds();

  let closed = false;
  const close = async (): Promise<void> => {
    while (background.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- Settled work can start more work, so check again until none is left.
      await Promise.allSettled(background);
    }
    if (!closed) {
      closed = true;
      await coreQueue.close();
      await blob.close();
      const authors = slack.authors();
      const webUsers = await Promise.all(
        [WEB_VIEWER_EMAIL, ...authors.map(slackAuthorEmail)].map((email) =>
          findUserByEmail(appContext, email),
        ),
      );
      await forgetAuthorizations(appContext, [
        ...authors.map((author) => author.userId),
        ...webUsers.flatMap((user) => (user ? [user.id] : [])),
      ]);
      const state = appContext.state;
      await Promise.all(
        authors.map((author) =>
          state.delete(slackAvatarSavedKey(SLACK_TEAM_ID, author.userId)),
        ),
      );
      await appContext.close();
    }
  };

  const replyMessages = new WeakMap<HistoryReply, string>();
  const knownThreadIds = new Set<string>();
  const calls: ReportCall[] = [];
  const currentUsage = (): FixtureUsage => ({
    gatewayRequests: gateway.requestCounts(),
  });
  const startedAtMs = Date.now();

  const waitForIdle = async (): Promise<void> => {
    const startedAtMs = Date.now();
    for (;;) {
      const deadline =
        Math.max(startedAtMs, coreQueue.dueAtMs() ?? 0) + idleTimeoutMs;
      const running = [...background];
      if (running.length === 0) {
        // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (background.size > 0) continue;
        if (coreQueue.hasRetries()) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
          await coreQueue.retryNow();
          continue;
        }
        const dueAtMs = (coreQueue.dueAtMs() ?? 0) + 50;
        if (dueAtMs <= Date.now()) break;
        // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, dueAtMs - Date.now())),
        );
        continue;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(
          `The agent was not idle within ${idleTimeoutMs / 1000} seconds`,
        );
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
      await Promise.race([
        Promise.allSettled(running),
        new Promise((resolve) => {
          timer = setTimeout(resolve, remainingMs);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    const errors = backgroundErrors.splice(0);
    if (errors.length > 0) {
      throw new AggregateError(errors, "Agent work failed");
    }
  };

  const postAutomationInput = async (input: AutomationInput): Promise<void> => {
    const response = await app.request(automationRequest(input));
    if (response.status !== 202) {
      throw new Error(
        `${input.kind} returned ${response.status}: ${await response.text()}`,
      );
    }
  };

  const sendInput = async (
    record: ThreadRecord,
    input: Input,
  ): Promise<void> => {
    if (record.surface === "automation") {
      throw new Error(
        "A Conversation from an automation takes no input before its first post",
      );
    }
    if (isAutomationInput(input)) {
      if (!record.started) {
        throw new Error(`run(${input.kind}) starts its own Conversation`);
      }
      await postAutomationInput(input);
      return;
    }
    if (input.kind === "complete_auth") {
      const prompt =
        input.author || input.link
          ? undefined
          : await readAuthorizationPrompt(
              api,
              record.threadId,
              record.viewerEmail,
            );
      if (prompt) {
        await completeAuthorization({
          app,
          link: prompt.url,
          provider: input.provider,
          userId: (await webViewerActor(appContext, record.viewerEmail)).userId,
        });
        return;
      }
      const { userId } = slack.registerAuthor(
        input.author ?? DEFAULT_SLACK_AUTHOR,
      );
      await completeAuthorization({
        app,
        link: slack
          .authorizationLinks({
            directMessageChannel:
              record.surface === "slack" && record.channelType === "im"
                ? record.channelId
                : undefined,
            userId,
          })
          .at(input.link === "first" ? 0 : -1),
        provider: input.provider,
        userId,
      });
      return;
    }
    if (input.kind === "app_home_unlink") {
      if (record.surface !== "slack") {
        throw new Error("appHomeUnlink() continues a Slack Conversation");
      }
      const { userId } = slack.registerAuthor(
        input.author ?? DEFAULT_SLACK_AUTHOR,
      );
      await postSlackAppHomeUnlink(appContext, app, {
        provider: input.provider,
        user: userId,
      });
      return;
    }
    if (input.kind === "inbox_item_action") {
      if (record.surface !== "web" || !record.started) {
        throw new Error("An inbox item action continues a web Conversation");
      }
      await actOnWebInboxItem(appContext, api, input, record);
      return;
    }
    const started = record.started;
    record.started = true;
    if (isAcpThreadId(record.threadId) && input.kind === "web_message") {
      if (input.files?.length) {
        throw new Error("An ACP message takes no files");
      }
      await postAcpMessage(appContext, {
        threadId: record.threadId,
        idempotencyKey: fixtureId("acp-message", 32),
        text: input.text,
        viewerEmail: record.viewerEmail,
      });
      return;
    }
    if (input.kind === "web_message") {
      await postWebMessage(api, {
        threadId: started || input.lead ? record.threadId : undefined,
        idempotencyKey: started
          ? fixtureId("web-message", 32)
          : record.idempotencyKey,
        input,
        viewerEmail: record.viewerEmail,
      });
      return;
    }
    if (record.surface !== "slack") {
      throw new Error("Slack input needs a Slack Conversation");
    }
    if (!started && input.kind !== "mention") {
      throw new Error("A Slack Conversation starts with slackMention()");
    }
    const fromApp = input.kind === "mention" && input.fromApp;
    const author = slack.registerAuthor(
      fromApp ? SLACK_APP : (input.author ?? DEFAULT_SLACK_AUTHOR),
    );
    const inAssistantThread =
      !started && input.kind === "mention" && input.assistantThread === true;
    if (inAssistantThread) {
      await postSlackAssistantThreadStarted(appContext, app, {
        channel: record.channelId,
        threadTs: record.threadTs,
        user: author.userId,
      });
      await waitForIdle();
    }
    const inThread = started || inAssistantThread;
    const ts = inThread
      ? slack.nextTs(input.kind === "mention" ? input.afterMs : undefined)
      : record.threadTs;
    const mention = isAppMention(input, record.channelType);
    const text = mention ? `<@${SLACK_BOT_USER_ID}> ${input.text}` : input.text;
    const files = input.files?.length
      ? { files: input.files.map(slack.addFile) }
      : undefined;
    const forwarded = input.forwarded
      ? { attachments: [forwardedMessage(input.forwarded)] }
      : undefined;
    slack.addThreadMessage(record.channelId, {
      ...(fromApp ? { bot_id: SLACK_APP_BOT_ID } : undefined),
      ...forwarded,
      ...files,
      text,
      thread_ts: record.threadTs,
      ts,
      user: author.userId,
    });
    await postSlackMessageEvent(appContext, app, {
      channel: record.channelId,
      channelType: record.channelType,
      ...(fromApp ? { botId: SLACK_APP_BOT_ID } : undefined),
      ...forwarded,
      ...files,
      mention,
      text,
      ...(inThread ? { threadTs: record.threadTs } : undefined),
      ts,
      user: author.userId,
    });
  };

  const newThread = async (
    first: MessageInput | InboxItemActionInput,
    history: CallOptions["history"],
  ): Promise<ThreadRecord> => {
    if (first.kind === "web_message" && first.lead) {
      return newRecord({
        threadId: await createLeadThread(
          api,
          WEB_VIEWER_EMAIL,
          first.spaceInstructions,
        ),
        idempotencyKey: fixtureId("web-conversation", 32),
        surface: "web",
      });
    }
    if (first.kind === "web_message" || first.kind === "inbox_item_action") {
      const idempotencyKey = fixtureId("web-conversation", 32);
      return newRecord({
        threadId:
          first.kind === "web_message" && first.acp
            ? `${ACP_THREAD_PREFIX}${fixtureId("acp-session", 32)}`
            : createThreadId({
                actorEmail: WEB_VIEWER_EMAIL,
                idempotencyKey,
              }),
        idempotencyKey,
        surface: "web",
      });
    }
    if (first.kind !== "mention" && !hasHistory(history)) {
      throw new Error("run() needs slackMention() or webMessage() first");
    }
    const mention = first.kind === "mention" ? first : undefined;
    if (mention?.assistantThread && mention.channelType === "channel") {
      throw new Error("An assistant thread is a direct message");
    }
    const channelType = mention?.assistantThread
      ? "im"
      : (mention?.channelType ?? "channel");
    const channelId =
      mention?.channel?.channelId ?? slack.newChannelId(channelType);
    const threadTs = slack.nextTs();
    const historyRoot = Array.isArray(history)
      ? history.find(
          (item): item is MentionInput | ThreadMessageInput =>
            item.kind === "mention" || item.kind === "thread_message",
        )
      : undefined;
    const root = historyRoot ?? first;
    const rootAuthor = slack.registerAuthor(
      root.author ?? DEFAULT_SLACK_AUTHOR,
    );
    return newRecord(
      {
        channelId,
        channelType,
        threadId: `slack:${channelId}:${threadTs}`,
        surface: "slack",
        threadTs,
      },
      slackAuthorEmail(rootAuthor),
    );
  };

  const newRecord = (
    loaded: (LoadedThread | AutomationThread) & {
      idempotencyKey?: string;
    },
    viewerEmail = WEB_VIEWER_EMAIL,
  ): ThreadRecord => {
    knownThreadIds.add(loaded.threadId);
    return {
      ...loaded,
      idempotencyKey: loaded.idempotencyKey ?? randomUUID(),
      lastSeq: BEFORE_FIRST_EVENT,
      started: false,
      viewerEmail,
      visibleMessages: [],
    };
  };

  const call = async (
    target: ThreadRecord | (() => ThreadRecord),
    send: () => Promise<void>,
    options: CallOptions,
  ): Promise<Thread> => {
    const slackCallIndex = readCapturedSlackApiCalls().length;
    const slackPostIndex = slack.posts().length;
    let sentInputs = 0;
    const progressActions = {
      send: async (input: Input) => {
        if (typeof target === "function") {
          throw new Error(
            "send() needs a Conversation from slackMention() or webMessage()",
          );
        }
        await sendInput(target, input);
        sentInputs += 1;
      },
    };
    let handlerError: { error: unknown } | undefined;
    const failCallOnError =
      <A extends unknown[]>(hook: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        try {
          await hook(...args);
        } catch (error) {
          handlerError ??= { error };
        }
      };
    if (options.onProgress) {
      const onProgress = options.onProgress;
      const report = async (progress: TurnProgress) => {
        const before = sentInputs;
        await onProgress(progress, progressActions);
        if (sentInputs > before) {
          await new Promise((resolve) => setTimeout(resolve, INPUT_SETTLE_MS));
        }
      };
      gateway.setProgressHook(failCallOnError(report));
      const reportPause = async (threadId: string) => {
        if (typeof target === "function" || threadId !== target.threadId) {
          return;
        }
        const { turns } = readCallEvents({
          afterSeq: BEFORE_FIRST_EVENT,
          threadId,
          detail: await readThreadDetail(api, threadId, target.viewerEmail),
        });
        if (turns.some((turn) => turn.status === "started")) {
          await report({ type: "paused" });
        }
      };
      coreQueue.setYieldHook(failCallOnError(reportPause));
      slack.setReplyHook(
        failCallOnError(async (post) => {
          await onProgress({ type: "reply", text: post.text }, progressActions);
        }),
      );
    }
    try {
      await send();
      await waitForIdle();
      if (handlerError) throw handlerError.error;
    } catch (error) {
      const failedRun = await readFailedCallRun({
        api,
        target,
        calls,
        error,
        usage: currentUsage(),
        startedAtMs,
      });
      await close();
      context.task.meta.harness = {
        name: "junior",
        run: failedRun,
      };
      throw error;
    } finally {
      gateway.setProgressHook(undefined);
      coreQueue.setYieldHook(undefined);
      slack.setReplyHook(undefined);
    }
    const record = typeof target === "function" ? target() : target;
    const detail = await readThreadDetail(
      api,
      record.threadId,
      record.viewerEmail,
    );
    const events = readCallEvents({
      afterSeq: record.lastSeq,
      threadId: record.threadId,
      detail,
    });
    const earlier = [...record.visibleMessages];
    record.lastSeq = events.lastSeq;
    const callPosts = slack.posts().slice(slackPostIndex);
    const { replies, visibleMessages } =
      record.surface === "web"
        ? { replies: events.replies, visibleMessages: events.visibleMessages }
        : slackCallReplies({
            durable: events,
            posts:
              record.surface === "automation"
                ? callPosts
                : callPosts.filter(
                    (post) =>
                      post.channel === record.channelId &&
                      post.threadTs === record.threadTs,
                  ),
            threadId: record.threadId,
          });
    record.visibleMessages.push(...visibleMessages);
    const thread = record.surface === "slack" ? record : undefined;
    const { files, reactions, statuses, threadTitles } = slackThreadEffects(
      thread ? readCapturedSlackApiCalls().slice(slackCallIndex) : [],
      thread,
    );
    const authorizationPrompt = await readAuthorizationPrompt(
      api,
      record.threadId,
      record.viewerEmail,
    );
    const usage = currentUsage();
    const callRun = toHarnessRun({
      threadId: record.threadId,
      earlier,
      usage,
      messages: visibleMessages,
      startedAtMs,
      toolCalls: events.toolCalls,
    });
    calls.push({
      threadId: record.threadId,
      events: callRun.session.events,
      turns: events.turns,
    });
    context.task.meta.harness = {
      name: "junior",
      run: combinedRun(calls, usage, startedAtMs),
    };
    const result = threadResult(record, {
      ...callRun,
      ...(authorizationPrompt
        ? { authorizationPrompt: authorizationPrompt.label }
        : undefined),
      compactions: events.compactions,
      compactionSummaries: events.compactionSummaries,
      files,
      reactions,
      replies,
      statuses,
      participantSlackUserIds: participantSlackUserIds(detail),
      threadTitles,
      title: detail.displayTitle,
      archived: Boolean(detail.archivedAt),
      status: detail.status,
      toolCalls: events.toolCalls,
      turns: events.turns,
      watchIds: await readWatchIds(api, record.threadId, record.viewerEmail),
    });
    const [firstPost] = record.surface === "automation" ? callPosts : [];
    if (firstPost) {
      Object.assign(record, {
        channelId: firstPost.channel,
        channelType: firstPost.channel.startsWith("D") ? "im" : "channel",
        surface: "slack",
        threadTs: firstPost.threadTs ?? firstPost.ts,
      });
    }
    return result;
  };

  const converse = async (
    record: ThreadRecord,
    input: Input | Input[],
    options: CallOptions,
  ): Promise<Thread> => {
    if (hasHistory(options.history)) {
      if (record.surface === "automation") {
        throw new Error("A Conversation from an automation takes no history");
      }
      record.lastSeq = await loadHistory(appContext, {
        api,
        conversation: record,
        items: options.history,
        replyMessages,
        slack,
        started: record.started,
        viewerEmail: record.viewerEmail,
      });
      record.started = true;
    }
    const inputs = Array.isArray(input) ? input : [input];
    return await call(
      record,
      async () => {
        if (inputs.length > 1) {
          coreQueue.hold();
        }
        try {
          // oxlint-disable-next-line no-await-in-loop -- Inputs of one call arrive in order.
          for (const next of inputs) await sendInput(record, next);
        } finally {
          coreQueue.release();
        }
      },
      options,
    );
  };

  const quickQuestion = async (
    record: ThreadRecord,
    askedReply: Reply | HistoryReply,
    quote: string,
  ): Promise<Thread> => {
    const messageId =
      "messageId" in askedReply
        ? askedReply.messageId
        : replyMessages.get(askedReply);
    if (!messageId) {
      throw new Error("quickQuestion() needs a reply from this test");
    }
    const response = await api.request(
      `/api/threads/${encodeURIComponent(record.threadId)}/quick-questions`,
      jsonRequest(record.viewerEmail, {
        idempotencyKey: fixtureId("fork", 32),
        messageId,
        quote,
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Quick question returned ${response.status}: ${await response.text()}`,
      );
    }
    const forked = startQuickQuestionResponseSchema.parse(
      await response.json(),
    );
    return await openWebThread(forked.threadId, record.viewerEmail);
  };

  const openWebThread = async (
    threadId: string,
    viewerEmail: string,
  ): Promise<Thread> => {
    const record = newRecord({ threadId, surface: "web" }, viewerEmail);
    record.started = true;
    const detail = await readThreadDetail(api, threadId, viewerEmail);
    const copied = readCallEvents({
      afterSeq: BEFORE_FIRST_EVENT,
      threadId,
      detail,
    });
    record.lastSeq = copied.lastSeq;
    record.visibleMessages = copied.visibleMessages;
    return threadResult(record, {
      ...toHarnessRun({
        threadId,
        earlier: record.visibleMessages,
        usage: currentUsage(),
        messages: [],
        startedAtMs,
        toolCalls: [],
      }),
      compactions: 0,
      compactionSummaries: [],
      files: [],
      reactions: [],
      replies: [],
      statuses: [],
      participantSlackUserIds: participantSlackUserIds(detail),
      threadTitles: [],
      title: detail.displayTitle,
      archived: Boolean(detail.archivedAt),
      status: detail.status,
      toolCalls: [],
      turns: [],
      watchIds: await readWatchIds(api, threadId, viewerEmail),
    });
  };

  const threadResult = (
    record: ThreadRecord,
    result: Omit<Thread, "child" | "continue" | "threadId" | "quickQuestion">,
  ): Thread => ({
    threadId: record.threadId,
    ...result,
    continue: (input, options = {}) =>
      runEvalWork(() => converse(record, input, options)),
    quickQuestion: (reply, quote) =>
      runEvalWork(() => quickQuestion(record, reply, quote)),
    child: (threadId) =>
      runEvalWork(() => openWebThread(threadId, record.viewerEmail)),
  });

  const runAutomation = async (
    input: AutomationInput,
    options: CallOptions,
  ): Promise<Thread> => {
    const sentIndex = workThreadIds().length;
    return await call(
      () => {
        const startedIds = [
          ...new Set(workThreadIds().slice(sentIndex)),
        ].filter((id) => !knownThreadIds.has(id));
        if (startedIds.length !== 1) {
          throw new Error(
            `${input.kind} started ${startedIds.length} Conversations; expected 1`,
          );
        }
        const record = newRecord(
          { threadId: startedIds[0]!, surface: "automation" },
          slackAuthorEmail(DEFAULT_SLACK_AUTHOR),
        );
        record.started = true;
        return record;
      },
      async () => await postAutomationInput(input),
      options,
    );
  };

  const run: RunAgent = async (input, options = {}) => {
    const inputs = Array.isArray(input) ? input : [input];
    const [first] = inputs;
    if (!first) throw new Error("run() needs an input");
    if (isAutomationInput(first)) {
      if (inputs.length > 1 || hasHistory(options.history)) {
        throw new Error(`run(${first.kind}) takes no other input or history`);
      }
      return await runAutomation(first, options);
    }
    if (first.kind === "complete_auth") {
      throw new Error("completeAuth() continues a Conversation");
    }
    if (first.kind === "app_home_unlink") {
      throw new Error("appHomeUnlink() continues a Slack Conversation");
    }
    return await converse(
      await newThread(first, options.history),
      input,
      options,
    );
  };

  const redeploy = async (next: JuniorAppOptions): Promise<void> => {
    if (closed) throw new Error("redeploy() needs an agent that is not closed");
    await waitForIdle();
    const previousContext = appContext;
    ({ app, api, appContext } = await deploy(next));
    await previousContext.close();
  };

  const createOtherSpace = (name: string) =>
    createSpace(api, OTHER_WEB_VIEWER_EMAIL, name);

  const optInToContextDistillation = async () => {
    const response = await api.request("/api/context-distillation", {
      ...jsonRequest(WEB_VIEWER_EMAIL, { enabled: true }),
      method: "PUT",
    });
    if (response.status !== 200) {
      throw new Error(
        `Context distillation returned ${response.status}: ${await response.text()}`,
      );
    }
  };

  return {
    run,
    close,
    redeploy,
    optInToContextDistillation,
    createOtherSpace,
    readThreadSpace: (threadId) =>
      readThreadSpace(api, WEB_VIEWER_EMAIL, threadId),
  };
}
