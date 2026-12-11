/**
 * One Junior app for one test, driven only through its routes.
 *
 * The agent, the model, Guardian, the turn router, titles, the reply policy,
 * compaction, Postgres, and Redis are real. Slack, Vercel Blob, and other
 * third-party APIs are MSW mocks. Other HTTP traffic goes through
 * Roach, the recording proxy, which replays model responses and the web pages that
 * `webFetch` reads. See `roach.json`. The fixture replaces only the
 * Vercel Queue transports and `waitUntil` with in-process versions, so it
 * knows when the agent is idle.
 */
import { randomUUID } from "node:crypto";
import { type HarnessRun } from "vitest-evals/harness";
import { createApp, type JuniorAppOptions } from "@/app";
import { startQuickQuestionResponseSchema } from "@/api/schema";
import { createConversationId } from "@/conversations/web-input";
import { findUserByEmail } from "@/chat/plugins/viewer";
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
  postWebMessage,
  readConversationSpace,
  createLeadConversation,
} from "./dashboard-requests";
import { fixtureId } from "./ids";
import { actOnWebInboxItem } from "./inbox";
import { automationRequest, isAutomationInput } from "./automation-request";
import { installWebReplay } from "./web";
import type { CallOptions, Conversation, RunAgent, TurnProgress } from "./call";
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
  type LoadedConversation,
} from "./history";
import type { VisibleMessage } from "./judge";
import { createInProcessWorkQueue } from "@junior-tests/fixtures/in-process-work-queue";
import { createPluginTaskDedupe } from "@junior-tests/fixtures/plugin-task-queue";
import {
  BEFORE_FIRST_EVENT,
  combinedRun,
  readAuthorizationPrompt,
  readCallEvents,
  readFailedCallRun,
  type ReportCall,
  readConversationDetail,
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

/**
 * Every call fails when the agent is not idle within this budget. The budget
 * does not include the time that a delivery waits for its delay.
 */
const IDLE_TIMEOUT_MS = 60_000;
/**
 * How long a model request waits after `onProgress` sent input. The product
 * checks for a stop every 500 ms and takes steering input at the next model
 * request. A replayed response comes back at once, so without this wait the
 * turn can go on before the product sees the input. A live model is slower,
 * so the recording run and the replay would take different paths.
 */
const INPUT_SETTLE_MS = 1_500;

/** Test hooks the fixture needs from Vitest. */
export interface FixtureTestContext {
  task: {
    /** The file, describe blocks, and name of the test. */
    fullName: string;
    meta: {
      harness?: { name: string; run: HarnessRun };
    };
  };
}

/**
 * A Conversation that an automation started. Its replies are the Slack posts
 * of the call. It takes no input until the automation posts; then it is the
 * Slack thread of the first post.
 */
type AutomationConversation = { conversationId: string; surface: "automation" };

/** What the fixture knows about one Conversation of the test. */
type ConversationRecord = (LoadedConversation | AutomationConversation) & {
  /** Key of the request that creates a web Conversation. */
  idempotencyKey: string;
  /** Whether an input or loaded history created the Conversation. */
  started: boolean;
  /** Last event seen by an earlier call or by history loading. */
  lastSeq: number;
  /** The person who started the Conversation reads its results. */
  viewerEmail: string;
  /** User-visible messages so far, for the judge's context. */
  visibleMessages: VisibleMessage[];
};

export interface FixtureAgent {
  /** Stop new deliveries and wait for running work. */
  close(): Promise<void>;
  /**
   * Replace the app with one that has these options, as a deploy does. Work
   * that runs finishes on the old app first. Stores, mocks, and the
   * Conversations of the test stay, so a Conversation continues on the new
   * app.
   */
  redeploy(options: JuniorAppOptions): Promise<void>;
  run: RunAgent;
  /**
   * Create a public Space as another person, from the Spaces page. The web
   * person is not a member of it.
   */
  createOtherSpace(name: string): Promise<{ id: string }>;
  /** Read the Space of a Conversation as the web person sees it. */
  readConversationSpace(
    conversationId: string,
  ): Promise<{ id: string; name: string } | null>;
}

/** Create the Junior app for one test and the calls that drive it. */
export async function createFixtureAgent(
  options: JuniorAppOptions,
  context: FixtureTestContext,
  engine: NonNullable<JuniorAppOptions["turnEngine"]>,
): Promise<FixtureAgent> {
  const queue = createInProcessWorkQueue();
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
  const queueApiUrl = await coreQueueApiUrl(engine);
  // The real sender drops a second send of one plugin task, and a core Turn's
  // end tasks can be sent twice.
  const firstPluginTaskSend = createPluginTaskDedupe();
  const deploy = async (appOptions: JuniorAppOptions) => {
    const deployed = await createApp({
      ...appOptions,
      turnEngine: engine,
      // The product waits 30 seconds after a watched event for more events.
      // An eval sends its events as one batch, so the wait only adds time.
      // `event-wake-delay.test.ts` in `packages/junior` covers the wait.
      limits: { ...appOptions.limits, eventWaitMs: 0 },
      queue: { ...appOptions.queue, apiUrl: queueApiUrl },
      conversationWorkQueue: (consume) => queue.connect(consume),
      // Plugin tasks run in process. A call is idle only after they finish.
      pluginTaskQueue: (consume) => ({
        send: async (message, sendOptions) => {
          if (firstPluginTaskSend(message, sendOptions)) {
            track(consume(message));
          }
        },
      }),
      // Background compaction jobs also run in process.
      backgroundCompactionQueue: (consume) => ({
        send: async (message) => track(consume(message)),
      }),
      waitUntil: (task) => track(typeof task === "function" ? task() : task),
    });
    return {
      app: deployed.app,
      appContext: deployed.context,
      api: createViewerApi(deployed.context, queue),
    };
  };
  // The context of the current deployment. Each deployment owns its own.
  let { app, api, appContext } = await deploy(options);
  // On the core Turn engine, core's Turn messages reach the current app.
  const coreQueue = await startEvalCoreQueue(appContext, {
    run: appContext.config.turnEngine === "core",
    fetch: async (request) => await app.request(request),
    track,
  });
  // The Conversations that got Turn work, in order: main sends each to its
  // work queue, and core sends each a wake.
  const workConversationIds = () =>
    coreQueue?.wokenConversationIds() ?? queue.sentConversationIds();

  let closed = false;
  const close = async (): Promise<void> => {
    queue.close();
    while (queue.pending().length > 0 || background.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- Settled work can start more work, so check again until none is left.
      await Promise.allSettled([...queue.pending(), ...background]);
    }
    if (!closed) {
      closed = true;
      await coreQueue?.close();
      await blob.close();
      // Each Slack person is also a dashboard person with their email. A web
      // Actor id is the User id.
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
      // Redis outlives the Postgres reset of each test. The saved-photo mark
      // means the Identity is linked to a User, and the next test loses that
      // link, so delete the mark too. Otherwise the next Turn skips the link
      // and its author gets no participant row.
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
  const knownConversationIds = new Set<string>();
  const calls: ReportCall[] = [];
  const currentUsage = (): FixtureUsage => ({
    gatewayRequests: gateway.requestCounts(),
  });
  const startedAtMs = Date.now();

  const waitForIdle = async (): Promise<void> => {
    const startedAtMs = Date.now();
    for (;;) {
      const waitingDueAtMs = queue.waitingDueAtMs();
      // The product delays some deliveries. For example, the worker checks
      // a busy Conversation again after 15 seconds. The budget starts when
      // the last delivery is due to start.
      const deadline =
        Math.max(
          startedAtMs,
          queue.latestStartAtMs(),
          waitingDueAtMs ?? 0,
          coreQueue?.dueAtMs() ?? 0,
        ) + IDLE_TIMEOUT_MS;
      const running = [...queue.running(), ...background];
      if (running.length === 0) {
        // Let work that a finished delivery started reach the queue.
        // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (queue.running().length > 0 || background.size > 0) continue;
        if (coreQueue?.hasRetries()) {
          // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
          await coreQueue.retryNow();
          continue;
        }
        // Core's queue server pushes a delayed send on its own timer, just
        // after it is due.
        const coreDueAtMs = (coreQueue?.dueAtMs() ?? 0) + 50;
        const dueAtMs =
          coreDueAtMs > Date.now()
            ? Math.min(queue.waitingDueAtMs() ?? coreDueAtMs, coreDueAtMs)
            : queue.waitingDueAtMs();
        if (dueAtMs === undefined) break;
        // A delivery that asked for more time starts once its due time
        // passes, as on Vercel.
        // oxlint-disable-next-line no-await-in-loop -- Wait for idle: each round checks the work that the round before started.
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, dueAtMs - Date.now())),
        );
        queue.startDueDeliveries();
        continue;
      }
      // When only delayed deliveries are left, do not wait for the delay.
      if (background.size === 0 && queue.startDelayedDelivery()) continue;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(
          `The agent was not idle within ${IDLE_TIMEOUT_MS / 1000} seconds`,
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
    const errors = [...queue.takeErrors(), ...backgroundErrors.splice(0)];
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

  /**
   * Post one input through its app route. The first web input creates the
   * Conversation, and the first Slack mention is the thread root.
   */
  const sendInput = async (
    record: ConversationRecord,
    input: Input,
  ): Promise<void> => {
    if (record.surface === "automation") {
      throw new Error(
        "A Conversation from an automation takes no input before its first post",
      );
    }
    if (isAutomationInput(input)) {
      // On a started Conversation, the automation input reaches its watches.
      if (!record.started) {
        throw new Error(`run(${input.kind}) starts its own Conversation`);
      }
      await postAutomationInput(input);
      return;
    }
    if (input.kind === "complete_auth") {
      // The dashboard shows the prompt of a turn that its person started.
      const prompt =
        input.author || input.link
          ? undefined
          : await readAuthorizationPrompt(
              api,
              record.conversationId,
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
            // In a direct message, Junior sends the link as a normal message.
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
    if (input.kind === "web_message") {
      await postWebMessage(api, {
        // The Lead exists before its first message.
        conversationId:
          started || input.lead ? record.conversationId : undefined,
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
    // The first message of an assistant thread is under the thread that
    // Slack started. Every other first message is the root of its thread.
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

  /** Create the record for a new Conversation. It starts with its first input. */
  const newConversation = async (
    first: MessageInput | InboxItemActionInput,
    history: CallOptions["history"],
  ): Promise<ConversationRecord> => {
    if (first.kind === "web_message" && first.lead) {
      return newRecord({
        conversationId: await createLeadConversation(
          api,
          WEB_VIEWER_EMAIL,
          first.spaceInstructions,
        ),
        idempotencyKey: fixtureId("web-conversation", 32),
        surface: "web",
      });
    }
    // An Inbox action comes from the dashboard.
    if (first.kind === "web_message" || first.kind === "inbox_item_action") {
      // The Conversation id comes from this key, and attachment ids come
      // from the Conversation id.
      const idempotencyKey = fixtureId("web-conversation", 32);
      return newRecord({
        conversationId: createConversationId({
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
    // The person who posted first in the thread reads the results.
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
        conversationId: `slack:${channelId}:${threadTs}`,
        surface: "slack",
        threadTs,
      },
      slackAuthorEmail(rootAuthor),
    );
  };

  const newRecord = (
    loaded: (LoadedConversation | AutomationConversation) & {
      idempotencyKey?: string;
    },
    viewerEmail = WEB_VIEWER_EMAIL,
  ): ConversationRecord => {
    knownConversationIds.add(loaded.conversationId);
    return {
      ...loaded,
      idempotencyKey: loaded.idempotencyKey ?? randomUUID(),
      lastSeq: BEFORE_FIRST_EVENT,
      started: false,
      viewerEmail,
      visibleMessages: [],
    };
  };

  /**
   * Send the inputs of one call and wait until the agent is idle. A target
   * function finds a Conversation that the call started, such as the one a
   * due automation started.
   */
  const call = async (
    target: ConversationRecord | (() => ConversationRecord),
    send: () => Promise<void>,
    options: CallOptions,
  ): Promise<Conversation> => {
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
        // The handler runs during a delivery of the worker.
        await queue.asInput(() => sendInput(target, input));
        sentInputs += 1;
      },
    };
    // MSW logs an error that a request handler throws and answers with a
    // failed response, which the product retries. Keep the first error of a
    // hook that runs in a handler, and fail the call with it.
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
      // Main requeues a paused turn, and core yields its wake.
      const reportPause = async (conversationId: string) => {
        if (
          typeof target === "function" ||
          conversationId !== target.conversationId
        ) {
          return;
        }
        // The worker also queues work for a message that waits for its own
        // turn. A turn is paused only when the reporting API still shows it
        // as started.
        const { turns } = readCallEvents({
          afterSeq: BEFORE_FIRST_EVENT,
          conversationId,
          detail: await readConversationDetail(
            api,
            conversationId,
            target.viewerEmail,
          ),
        });
        if (turns.some((turn) => turn.status === "started")) {
          await report({ type: "paused" });
        }
      };
      queue.setRequeueHook(reportPause);
      coreQueue?.setYieldHook(failCallOnError(reportPause));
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
      // Keep the partial transcript before cleanup removes the test identities.
      // A timeout must show the work that was still running, not an empty run.
      const failedRun = await readFailedCallRun({
        api,
        target,
        calls,
        error,
        usage: currentUsage(),
        startedAtMs,
      });
      // Work must not outlive the test and reach closed stores.
      await close();
      // Record the run, so the eval report counts the test as a failed eval.
      // Without a run, the report gate fails hard, as for a broken setup.
      context.task.meta.harness = {
        name: "junior",
        run: failedRun,
      };
      throw error;
    } finally {
      gateway.setProgressHook(undefined);
      queue.setRequeueHook(undefined);
      coreQueue?.setYieldHook(undefined);
      slack.setReplyHook(undefined);
    }
    const record = typeof target === "function" ? target() : target;
    const detail = await readConversationDetail(
      api,
      record.conversationId,
      record.viewerEmail,
    );
    const events = readCallEvents({
      afterSeq: record.lastSeq,
      conversationId: record.conversationId,
      detail,
    });
    const earlier = [...record.visibleMessages];
    record.lastSeq = events.lastSeq;
    // Slack people see thread posts, including posts Junior does not store,
    // such as the opt-out acknowledgement. An automation posts to its
    // destination, and it is the only work of its call.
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
            conversationId: record.conversationId,
          });
    record.visibleMessages.push(...visibleMessages);
    const thread = record.surface === "slack" ? record : undefined;
    const { files, reactions, statuses, threadTitles } = slackThreadEffects(
      thread ? readCapturedSlackApiCalls().slice(slackCallIndex) : [],
      thread,
    );
    const authorizationPrompt = await readAuthorizationPrompt(
      api,
      record.conversationId,
      record.viewerEmail,
    );
    const usage = currentUsage();
    const callRun = toHarnessRun({
      conversationId: record.conversationId,
      earlier,
      usage,
      messages: visibleMessages,
      startedAtMs,
      toolCalls: events.toolCalls,
    });
    calls.push({
      conversationId: record.conversationId,
      events: callRun.session.events,
      turns: events.turns,
    });
    context.task.meta.harness = {
      name: "junior",
      run: combinedRun(calls, usage, startedAtMs),
    };
    const result = conversationResult(record, {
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
      watchIds: await readWatchIds(
        api,
        record.conversationId,
        record.viewerEmail,
      ),
    });
    // A person can reply in the thread of the automation's first post.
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

  /** Load history, then send the inputs as one call. */
  const converse = async (
    record: ConversationRecord,
    input: Input | Input[],
    options: CallOptions,
  ): Promise<Conversation> => {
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
        // Inputs in one call arrive before the worker runs, as one batch.
        if (inputs.length > 1) {
          queue.hold();
          coreQueue?.hold();
        }
        try {
          // oxlint-disable-next-line no-await-in-loop -- Inputs of one call arrive in order.
          for (const next of inputs) await sendInput(record, next);
        } finally {
          queue.release();
          coreQueue?.release();
        }
      },
      options,
    );
  };

  const quickQuestion = async (
    record: ConversationRecord,
    askedReply: Reply | HistoryReply,
    quote: string,
  ): Promise<Conversation> => {
    const messageId =
      "messageId" in askedReply
        ? askedReply.messageId
        : replyMessages.get(askedReply);
    if (!messageId) {
      throw new Error("quickQuestion() needs a reply from this test");
    }
    const response = await api.request(
      `/api/conversations/${encodeURIComponent(record.conversationId)}/quick-questions`,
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
    // The person who asks owns the Quick question.
    return await openWebConversation(forked.conversationId, record.viewerEmail);
  };

  /**
   * Open a web Conversation that already exists, such as a Quick question or
   * a child, as one person. Its stored messages are the earlier messages of
   * its calls.
   */
  const openWebConversation = async (
    conversationId: string,
    viewerEmail: string,
  ): Promise<Conversation> => {
    const record = newRecord({ conversationId, surface: "web" }, viewerEmail);
    record.started = true;
    const detail = await readConversationDetail(
      api,
      conversationId,
      viewerEmail,
    );
    const copied = readCallEvents({
      afterSeq: BEFORE_FIRST_EVENT,
      conversationId,
      detail,
    });
    record.lastSeq = copied.lastSeq;
    record.visibleMessages = copied.visibleMessages;
    return conversationResult(record, {
      ...toHarnessRun({
        conversationId,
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
      watchIds: await readWatchIds(api, conversationId, viewerEmail),
    });
  };

  const conversationResult = (
    record: ConversationRecord,
    result: Omit<
      Conversation,
      "child" | "continue" | "conversationId" | "quickQuestion"
    >,
  ): Conversation => ({
    conversationId: record.conversationId,
    ...result,
    continue: (input, options = {}) =>
      runEvalWork(() => converse(record, input, options)),
    quickQuestion: (reply, quote) =>
      runEvalWork(() => quickQuestion(record, reply, quote)),
    child: (conversationId) =>
      runEvalWork(() =>
        openWebConversation(conversationId, record.viewerEmail),
      ),
  });

  /** Send an automation input and return the Conversation it started. */
  const runAutomation = async (
    input: AutomationInput,
    options: CallOptions,
  ): Promise<Conversation> => {
    const sentIndex = workConversationIds().length;
    return await call(
      () => {
        const startedIds = [
          ...new Set(workConversationIds().slice(sentIndex)),
        ].filter((id) => !knownConversationIds.has(id));
        if (startedIds.length !== 1) {
          throw new Error(
            `${input.kind} started ${startedIds.length} Conversations; expected 1`,
          );
        }
        const record = newRecord(
          { conversationId: startedIds[0]!, surface: "automation" },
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
      await newConversation(first, options.history),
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

  return {
    run,
    close,
    redeploy,
    createOtherSpace,
    readConversationSpace: (conversationId) =>
      readConversationSpace(api, WEB_VIEWER_EMAIL, conversationId),
  };
}
