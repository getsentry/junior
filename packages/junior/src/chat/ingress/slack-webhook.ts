import type { AppContext } from "@/app/context-types";
import { writeConversationTitle } from "@/turn-steps/turn-end-tasks";
import { presentSlackAnnotationDetails } from "@/chat/slack/annotation-details";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  slackAssistantThreadSchema,
  slackChannelScope,
  slackEventEnvelopeSchema,
  type SlackEventEnvelope,
  type SlackInboundEvent,
} from "./slack-payload";
import { unfurlDashboardConversationLinks } from "./slack-conversation-unfurl";
import { handleSlackForm } from "./slack-form";
import { ingestChannelMessage } from "./slack-channel-message";
import {
  holdSubscribedSlackMessage,
  interruptsRunningTurn,
} from "./slack-passive-route";
import { saveSkippedSlackMessage } from "./slack-skipped-message";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import { resumeConversationDelivery } from "@/chat/conversations/delivery-pause";
import { pushConversationInboxItemsNow } from "@/chat/notifications/inbox-item-push";
import { handleSlackStop, slackStopButtonRequest } from "./slack-stop";
import type { SlackInteractionInputFacts } from "./slack-interaction-input";
import { shouldIgnoreMessageSubtype } from "./slack-message-subtypes";
import {
  joinCreatedSlackChannel,
  slackChannelCreatedEnvelopeSchema,
} from "./slack-channel-created";
import { ThreadImpl, type Message, type StateAdapter } from "chat";
import type { SlackTurnRuntime } from "@/chat/providers/slack/runtime";
import {
  startProcessingReaction,
  type ProcessingReaction,
} from "@/chat/providers/slack/processing-reaction";
import type { ConversationStore } from "@/chat/conversations/store";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  appendAndEnqueueInboundMessage,
  isInboundMessageSaved,
} from "@/chat/task-execution/store";
import type { InboundMessage } from "@/chat/task-execution/state";
import { withLock } from "@/chat/state/locks";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { SlackConversationRoute } from "@/chat/task-execution/slack-metadata";
import {
  runWithSlackInstallation,
  verifySlackSignature,
  type SlackInstallationContext,
} from "@/chat/slack/adapter-context";
import { eventMentionsBot } from "@/chat/ingress/bot-mention";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import {
  getThreadStopDecision,
  SubscribedReplyReason,
} from "@/chat/services/subscribed-decision";
import { parseContent } from "@/chat/slack/message/content";
import { stripLeadingBotMention } from "@/chat/runtime/thread-context";
import {
  normalizeIncomingSlackThreadId,
  withNormalizedThreadId,
} from "@/chat/ingress/message-router";
import {
  isSlackWorkspaceMember,
  slackWorkspaceBotId,
} from "@/chat/ingress/workspace-membership";
import { isTrustedSlackAuthor } from "@/chat/identities/trust";
import { slackMessageAttributes } from "./slack-message-telemetry";
import { runWithWorkspaceTeamId } from "@/chat/slack/workspace-context";
import { parseSlackThreadId } from "@/chat/slack/context";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { closeInboxItemsAnsweredByReply } from "@/chat/inbox-items/actions";
import { SlackEventPersistenceError } from "./slack-event-persistence-error";
import { createSlackActor, parseActorUserId } from "@/chat/actor";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { bindMessageAuthorIdentityId } from "@/chat/services/message-actor-identity";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { publishAppHomeView } from "@/chat/slack/app-home";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import { presentSlackAutomationDetails } from "@/chat/slack/automation-details";
import { getSlackClient } from "@/chat/slack/client";
import {
  logException,
  setSpanAttributes,
  withLogContext,
  withSpan,
  type LogContext,
} from "@/chat/logging";
import type { WaitUntilFn } from "@/handlers/types";

function slackEventLogContext(
  event: SlackInboundEvent | undefined,
): LogContext {
  const channelId = event?.channel?.trim() || undefined;
  const threadTs = event?.thread_ts?.trim() || event?.ts?.trim() || undefined;
  const conversationId =
    channelId && threadTs ? `slack:${channelId}:${threadTs}` : undefined;
  return {
    platform: "slack",
    conversationId,
    messageConversationId: conversationId,
    destinationName: channelId,
    userId: event?.user?.trim() || undefined,
  };
}

export interface SlackWebhookServices {
  app: AppContext;
  getUserTokenStore?: () => UserTokenStore;
  getSlackAdapter: () => SlackAdapter;
  queue: ConversationWorkQueue;
  conversationStore?: ConversationStore;
  /** Join each public channel created after this is on. Defaults to off. */
  autoJoinNewChannels?: boolean;
  runtime: Pick<
    SlackTurnRuntime<unknown>,
    | "handleAssistantContextChanged"
    | "handleAssistantThreadStarted"
    | "handleNewMention"
    | "handleSubscribedMessage"
  >;
  state?: StateAdapter;
}

function enqueue(waitUntil: WaitUntilFn, task: Promise<void>): void {
  waitUntil(task);
}

function getUserTokenStore(services: SlackWebhookServices): UserTokenStore {
  return services.getUserTokenStore?.() ?? createUserTokenStore(services.app);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function installationFromEnvelope(
  body: Pick<
    SlackEventEnvelope,
    "enterprise_id" | "is_enterprise_install" | "team_id"
  >,
): SlackInstallationContext {
  return {
    teamId: body.team_id,
    enterpriseId: body.enterprise_id,
    isEnterpriseInstall: body.is_enterprise_install === true,
  };
}

function isDmEvent(event: SlackInboundEvent): boolean {
  return event.channel_type === "im" || event.channel?.startsWith("D") === true;
}

function normalizeMessageThreadId(message: Message): {
  message: Message;
  threadId: string;
} {
  const threadId = normalizeIncomingSlackThreadId(message.threadId, message);
  return {
    message: withNormalizedThreadId(message, threadId),
    threadId,
  };
}

async function buildThread(args: {
  adapter: SlackAdapter;
  message: Message;
  route: SlackConversationRoute;
  state: StateAdapter;
}): Promise<ThreadImpl> {
  const normalized = normalizeMessageThreadId(args.message);
  return new ThreadImpl({
    adapter: args.adapter,
    stateAdapter: args.state,
    id: normalized.threadId,
    channelId: args.adapter.channelIdFromThreadId(normalized.threadId),
    channelVisibility: args.adapter.getChannelVisibility(normalized.threadId),
    currentMessage: normalized.message,
    initialMessage: normalized.message,
    isDM: args.adapter.isDM(normalized.threadId),
    isSubscribedContext: args.route === "subscribed",
  });
}

function shouldIgnoreMessage(message: Message): boolean {
  return message.author.isMe || !parseActorUserId(message.author.userId);
}

/**
 * Resolve the Slack author Identity at ingress and bind its id to the message.
 * Ingress does no profile lookup. The worker adds the profile names later.
 * A bot author gets one only when it is in `allowedBotUserIds`, because only
 * those bots start Turns.
 */
async function bindSlackAuthorIdentity(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: Message,
  installation: SlackInstallationContext,
  allowedBotUserIds: readonly string[],
): Promise<void> {
  const teamId = installation.teamId;
  const userId = parseActorUserId(message.author.userId);
  if (
    !teamId ||
    !userId ||
    (message.author.isBot === true && !allowedBotUserIds.includes(userId))
  ) {
    return;
  }
  bindMessageAuthorIdentityId(
    message,
    await resolveActorIdentityId(
      app,
      app.sql,
      createSlackActor(teamId, userId, null),
    ),
  );
}

function shouldPersistBeforeAck(body: SlackEventEnvelope): boolean {
  return body.event?.type === "app_mention" || body.event?.type === "message";
}

async function resolveSlackConversationId(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    canonicalThreadId: string;
    /** Claim an unowned thread for the Conversation this message starts. */
    claimAtMs?: number;
    conversationStore?: ConversationStore | undefined;
    installation: SlackInstallationContext;
  },
): Promise<string> {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- reads the Slack-native Thread.id of an inbound message
  const providerThread = parseSlackThreadId(args.canonicalThreadId);
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  if (!providerThread) {
    return args.canonicalThreadId;
  }
  const ownerId = await findSlackThreadOwnerId(app, {
    channelId: providerThread.channelId,
    conversationStore,
    teamId: args.installation.teamId ?? "",
    threadTs: providerThread.threadTs,
  });
  if (ownerId) {
    return ownerId;
  }
  if (args.claimAtMs === undefined || !args.installation.teamId) {
    return args.canonicalThreadId;
  }
  // Claim the thread now, not at the first reply. Otherwise another
  // Conversation that posts here first takes the thread, and later replies
  // split between the two.
  return await conversationStore.claimProviderConversation({
    atMs: args.claimAtMs,
    conversationId: args.canonicalThreadId,
    provider: "slack",
    providerConversationId: providerThread.threadTs,
    providerDestinationId: providerThread.channelId,
    providerTenantId: args.installation.teamId,
  });
}

/**
 * Build the mailbox input for one Slack message. A message and a `stop` get
 * the same `inboundMessageId`, so each Slack message is handled once.
 */
async function buildSlackInput(args: {
  adapter: SlackAdapter;
  conversationId: string;
  facts?: SlackInteractionInputFacts | undefined;
  installation: SlackInstallationContext;
  message: Message;
  receivedAtMs: number;
  route: SlackConversationRoute;
  state: StateAdapter;
}): Promise<{ inbound: InboundMessage; thread: ThreadImpl }> {
  const thread = await buildThread(args);
  return {
    inbound: buildSlackInboundMessage({
      conversationId: args.conversationId,
      installation: args.installation,
      reviewItemChange: args.facts?.reviewItemChange,
      message: args.message,
      receivedAtMs: args.receivedAtMs,
      route: args.route,
      thread,
    }),
    thread,
  };
}

// Persisting a Slack message appends it, and titles a thread whose request
// ingress answered with no Turn.
type PersistApp = Parameters<typeof appendAndEnqueueInboundMessage>[0] &
  Parameters<typeof writeConversationTitle>[0];

async function persistSlackMessage(
  app: PersistApp,
  args: {
    adapter: SlackAdapter;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    conversationStore?: ConversationStore | undefined;
    queue: ConversationWorkQueue;
    receivedAtMs: number;
    route: SlackConversationRoute;
    state: StateAdapter;
    conversationId?: string;
  },
): Promise<void> {
  const canonicalThreadId = normalizeIncomingSlackThreadId(
    args.message.threadId,
    args.message,
  );
  const conversationId =
    args.conversationId ??
    (await resolveSlackConversationId(app, {
      canonicalThreadId,
      ...(args.route === "mention"
        ? { claimAtMs: args.receivedAtMs }
        : undefined),
      conversationStore: args.conversationStore,
      installation: args.installation,
    }));
  const { inbound, thread } = await buildSlackInput({
    ...args,
    conversationId,
  });
  // On core, Junior decides after Slack's ack whether to answer a thread
  // message with no mention, as main's worker does.
  // A `!!` reply while a Turn runs steers instead, with main's receipt.
  const coreSubscribed =
    args.route === "subscribed" && app.config.turnEngine === "core";
  if (coreSubscribed && !(await interruptsRunningTurn(app, inbound))) {
    await holdSubscribedSlackMessage(app, inbound);
    return;
  }
  const isSaved = () =>
    isInboundMessageSaved(app, {
      conversationId,
      inboundMessageId: inbound.inboundMessageId,
      messageId: args.message.id,
      state: args.state,
    });
  let receipt: ProcessingReaction | undefined;
  if ((args.route === "mention" || coreSubscribed) && !(await isSaved())) {
    // Ingress is serialized per thread. React before publishing new input so
    // neither a fast worker nor a duplicate delivery can leave a stale reaction.
    receipt = await startProcessingReaction(app, {
      message: args.message,
      thread,
      timeoutMs: 1_000,
    });
  }
  const appended = await appendAndEnqueueInboundMessage(app, {
    message: inbound,
    conversationStore: args.conversationStore,
    queue: args.queue,
    slackBotUserId: args.adapter.botUserId,
    ...(coreSubscribed ? { slackReceipt: true } : undefined),
    state: args.state,
  }).catch(async (error: unknown) => {
    // A failed queue send can follow a successful append. Keep that receipt:
    // retries or heartbeat recovery can still process the saved input.
    const kept = await isSaved();
    if (!kept) {
      await receipt?.stop();
    }
    throw new SlackEventPersistenceError(error, kept);
  });
  // As main's Slack Turn, a request that ingress answered with no Turn
  // starts the title once its Messages are stored.
  if (appended.answered) {
    await writeConversationTitle(app, conversationId);
  }
}

async function routeParsedMessage(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    adapter: SlackAdapter;
    allowedBotUserIds: readonly string[];
    botUserName: string;
    event: SlackInboundEvent;
    installation: SlackInstallationContext;
    message: Message;
    conversationStore?: ConversationStore | undefined;
    queue: ConversationWorkQueue;
    receivedAtMs: number;
    /** Run the task after the caller releases the thread's ingress lock. */
    runAfterUnlock: (task: () => Promise<void>) => void;
    state: StateAdapter;
  },
): Promise<void> {
  if (shouldIgnoreMessage(args.message)) {
    return;
  }

  const normalized = normalizeMessageThreadId(args.message);
  const message = normalized.message;
  const canonicalThreadId = normalized.threadId;
  const isMention = eventMentionsBot(args.event, args.adapter.botUserId);
  if (isMention) {
    message.isMention = true;
  }

  const isDirectMessage = isDmEvent(args.event);
  const isSubscribed =
    !isDirectMessage &&
    !isMention &&
    (await args.state.isSubscribed(canonicalThreadId));
  const route: SlackConversationRoute | undefined =
    isDirectMessage || isMention
      ? "mention"
      : isSubscribed
        ? "subscribed"
        : undefined;
  if (!route) {
    await ingestChannelMessage(app, {
      author: { kind: "user", userId: message.author.userId },
      event: args.event,
      queue: args.queue,
      teamId: args.installation.teamId,
    });
    return;
  }

  const stopDecision = getThreadStopDecision({
    botUserName: args.botUserName,
    rawText: args.event.text ?? "",
    text: args.event.text ?? "",
    isExplicitMention: isMention,
  });
  const isAuthorTrusted = () =>
    isTrustedSlackAuthor(app, {
      isBot: message.author.isBot === true,
      state: args.state,
      teamId: args.installation.teamId,
      user: args.event.user,
    });
  // Passive thread messages and stops are not checked for the allowed domains.
  if (!stopDecision && route === "mention" && !(await isAuthorTrusted())) {
    return;
  }

  await bindSlackAuthorIdentity(
    app,
    message,
    args.installation,
    args.allowedBotUserIds,
  );
  const conversationId = await resolveSlackConversationId(app, {
    canonicalThreadId,
    ...(route === "mention" && !stopDecision
      ? { claimAtMs: args.receivedAtMs }
      : undefined),
    conversationStore: args.conversationStore,
    installation: args.installation,
  });

  if (stopDecision) {
    const { inbound } = await buildSlackInput({
      adapter: args.adapter,
      conversationId,
      installation: args.installation,
      message,
      receivedAtMs: args.receivedAtMs,
      route,
      state: args.state,
    });
    await handleSlackStop(app, {
      adapter: args.adapter,
      canonicalThreadId,
      conversationId,
      conversationStore: args.conversationStore,
      queue: args.queue,
      request: inbound,
      // ast-grep-ignore: no-slack-thread-from-conversation-id -- reads the Slack-native Thread.id of an inbound message
      slackThread: parseSlackThreadId(canonicalThreadId),
      state: args.state,
      stopMessage: {
        message,
        stopReason: stopDecision.reasonDetail ?? stopDecision.reason,
      },
    });
    return;
  }

  // A mention in the thread attaches a detached Conversation again.
  if (
    route === "mention" &&
    (await resumeConversationDelivery(app, conversationId))
  ) {
    await pushConversationInboxItemsNow(app, conversationId);
  }

  // Keep non-mention thread messages as Conversation history without waking a
  // worker when passive routing is off. Later explicit mentions still need them.
  // Write to the Conversation that owns the thread, which mention Turns read.
  if (isSubscribed && !isExperimentalFeatureEnabled(app, "passive-routing")) {
    await saveSkippedSlackMessage(app, {
      conversationId,
      message,
      skippedReason: `${SubscribedReplyReason.PassiveDisabled}:passive-routing`,
    });
    return;
  }

  const persist = () =>
    persistSlackMessage(app, {
      adapter: args.adapter,
      installation: args.installation,
      message,
      conversationId,
      conversationStore: args.conversationStore,
      queue: args.queue,
      receivedAtMs: args.receivedAtMs,
      route,
      state: args.state,
    });
  // A message from a person to Junior answers the open questions that the
  // agent asked in this Conversation, like a click on their cards. A reply in
  // a subscribed thread starts a Turn too, so it answers in the same way. It
  // skips the allowed domain check above. The close checks the domain only
  // when an open item can match, so most replies need no profile lookup.
  const closeAnswered = async () => {
    if (message.author.isBot === true) return;
    await closeInboxItemsAnsweredByReply(app, {
      ...(route === "subscribed" ? { canAnswer: isAuthorTrusted } : undefined),
      conversationId,
      delivery: {
        queue: args.queue,
        show: createInboxItemShow(app, () => args.adapter),
      },
      resolveUser: async () => {
        const teamId = args.installation.teamId;
        const userId = parseActorUserId(message.author.userId);
        if (!teamId || !userId) return undefined;
        return (
          await readActorIdentity(app, createSlackActor(teamId, userId, null))
        )?.user;
      },
      text: stripLeadingBotMention(parseContent(message).topLevelText, {
        botUserId: args.adapter.botUserId,
        botUserName: args.botUserName,
        stripLeadingSlackMentionToken: true,
      }),
    });
  };
  // The close can call the decision model, so it runs after the ingress
  // lock is released and does not block later messages in the thread.
  try {
    await persist();
  } catch (error) {
    // A failed queue wake can follow a saved reply. The reply still answers.
    if (error instanceof SlackEventPersistenceError && error.saved) {
      args.runAfterUnlock(closeAnswered);
    }
    throw error;
  }
  args.runAfterUnlock(closeAnswered);
}

async function handleSlackEvent(args: {
  body: SlackEventEnvelope;
  services: SlackWebhookServices;
}): Promise<void> {
  const event = args.body.event;
  if (!event) {
    return;
  }

  const adapter = args.services.getSlackAdapter();
  const state = args.services.state ?? args.services.app.state;
  await state.connect();
  const installation = installationFromEnvelope(args.body);
  const channelScope = slackChannelScope(args.body);
  const receivedAtMs = Date.now();

  async function publishAppHomeViewBestEffort(userId: string): Promise<void> {
    await withLogContext({ platform: "slack", userId }, async () => {
      try {
        await publishAppHomeView(
          args.services.app,
          getSlackClient(args.services.app),
          userId,
          getUserTokenStore(args.services),
        );
      } catch (error) {
        logException(error, "slack.app_home.publish.failed");
      }
    });
  }

  await runWithWorkspaceTeamId(installation.teamId, () =>
    runWithSlackInstallation(args.services.app, {
      adapter,
      installation,
      state,
      task: async () => {
        if (
          event.type === "assistant_thread_started" ||
          event.type === "assistant_thread_context_changed"
        ) {
          const parsed = slackAssistantThreadSchema.safeParse(
            event["assistant_thread"],
          );
          if (!parsed.success) return;

          const thread = parsed.data;
          const callback = {
            channelId: thread.channel_id,
            context: { channelId: thread.context.channel_id },
            threadId: adapter.encodeThreadId({
              channel: thread.channel_id,
              threadTs: thread.thread_ts,
            }),
            threadTs: thread.thread_ts,
            userId: thread.user_id,
          };
          if (event.type === "assistant_thread_started") {
            await args.services.runtime.handleAssistantThreadStarted(callback);
          } else {
            await args.services.runtime.handleAssistantContextChanged(callback);
          }
          return;
        }

        if (event.type === "entity_details_requested") {
          const ref = event["external_ref"];
          if (
            ref &&
            typeof ref === "object" &&
            "type" in ref &&
            ref.type === "annotation"
          ) {
            await presentSlackAnnotationDetails(
              args.services.app,
              event,
              installation.teamId,
            );
          } else {
            await presentSlackAutomationDetails(
              args.services.app,
              event,
              installation.teamId,
            );
          }
          return;
        }

        if (event.type === "link_shared") {
          await unfurlDashboardConversationLinks(args.services.app, {
            event,
            channelScope,
            state,
            teamId: installation.teamId,
          });
          return;
        }

        if (event.type === "app_home_opened" && event.user) {
          await publishAppHomeViewBestEffort(event.user);
          return;
        }

        if (
          event.type === "agent_session_stopped" &&
          event.channel &&
          event.thread_ts
        ) {
          if (!(await isSlackWorkspaceMember(args.services.app, event, state)))
            return;
          const channelId = event.channel;
          const threadTs = event.thread_ts;
          const routed = await withLock(
            state,
            `slack:ingress:slack:${channelId}:${threadTs}`,
            async () => {
              const canonicalThreadId = `slack:${channelId}:${threadTs}`;
              const conversationId = await resolveSlackConversationId(
                args.services.app,
                {
                  canonicalThreadId,
                  conversationStore: args.services.conversationStore,
                  installation,
                },
              );
              await handleSlackStop(args.services.app, {
                adapter,
                canonicalThreadId,
                conversationId,
                conversationStore: args.services.conversationStore,
                queue: args.services.queue,
                request: event.event_ts
                  ? slackStopButtonRequest({
                      channelId,
                      conversationId,
                      eventTs: event.event_ts,
                      installation,
                    })
                  : undefined,
                slackThread: { channelId, threadTs },
                state,
              });
            },
            { keepAlive: true, waitMs: 10_000 },
          );
          if (!routed.acquired) {
            throw new Error("Could not acquire Slack ingress lock");
          }
          return;
        }

        if (
          (event.type === "message" || event.type === "app_mention") &&
          !shouldIgnoreMessageSubtype(event) &&
          event.channel &&
          event.ts
        ) {
          // Junior is read-only in a channel shared with another
          // organization: no post there starts a Turn or an automation, so
          // no reply exposes internal data. Tools can still read the channel.
          if (channelScope === "external") return;
          // A post with a bot ID and no user, such as from an app
          // integration, runs only channel-message automations that name the
          // bot. It never starts a Turn. A post that mentions Junior runs
          // nothing, the same as a mention from a person.
          if (event.user === undefined && event.bot_id !== undefined) {
            const botId = await slackWorkspaceBotId(
              args.services.app,
              event,
              channelScope,
              state,
            );
            setSpanAttributes({
              "app.slack.membership": botId ? "verified" : "unverified",
            });
            if (!botId || eventMentionsBot(event, adapter.botUserId)) return;
            await ingestChannelMessage(args.services.app, {
              author: { kind: "bot", botId },
              event,
              queue: args.services.queue,
              teamId: installation.teamId,
            });
            return;
          }
          const member = await isSlackWorkspaceMember(
            args.services.app,
            event,
            state,
          );
          setSpanAttributes({
            "app.slack.membership": member ? "verified" : "unverified",
          });
          if (!member) return;
          const message = adapter.parseMessage(event);
          let afterUnlock: (() => Promise<void>) | undefined;
          // The task runs after the lock is released, also when routing throws.
          const routed = await withLock(
            state,
            `slack:ingress:${normalizeMessageThreadId(message).threadId}`,
            () =>
              routeParsedMessage(args.services.app, {
                adapter,
                allowedBotUserIds:
                  args.services.app.config.trust.allowedBotUserIds,
                botUserName: args.services.app.config.bot.userName,
                event,
                installation,
                message,
                conversationStore: args.services.conversationStore,
                queue: args.services.queue,
                receivedAtMs,
                runAfterUnlock: (task) => {
                  afterUnlock = task;
                },
                state,
              }),
            { keepAlive: true, waitMs: 10_000 },
            // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the returned promise.
          ).finally(() => afterUnlock?.());
          if (!routed.acquired) {
            throw new Error("Could not acquire Slack ingress lock");
          }
        }
      },
    }),
  );
}

/**
 * Persist one Slack input as a mention under the thread's ingress lock.
 * Slack does not retry interactions. Saved input still runs through heartbeat
 * recovery, so a failed queue send after the append does not reject it.
 */
async function persistSlackMentionWithLock(
  app: PersistApp,
  args: {
    adapter: SlackAdapter;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    services: SlackWebhookServices;
    state: StateAdapter;
  },
): Promise<void> {
  const { message, threadId } = normalizeMessageThreadId(args.message);
  await bindSlackAuthorIdentity(
    args.services.app,
    message,
    args.installation,
    args.services.app.config.trust.allowedBotUserIds,
  );
  try {
    const routed = await withLock(
      args.state,
      `slack:ingress:${threadId}`,
      () =>
        persistSlackMessage(app, {
          adapter: args.adapter,
          facts: args.facts,
          installation: args.installation,
          message,
          conversationStore: args.services.conversationStore,
          queue: args.services.queue,
          receivedAtMs: Date.now(),
          route: "mention",
          state: args.state,
        }),
      { keepAlive: true, waitMs: 10_000 },
    );
    if (!routed.acquired) {
      throw new Error("Could not acquire Slack ingress lock");
    }
  } catch (error) {
    if (error instanceof SlackEventPersistenceError && error.saved) {
      logException(error.cause, "slack.event.wake.failed");
      return;
    }
    throw error;
  }
}

/** Handle Slack webhooks by enqueueing durable conversation work. */
export async function handleSlackWebhook(args: {
  request: Request;
  services: SlackWebhookServices;
  waitUntil: WaitUntilFn;
}): Promise<Response> {
  const adapter = args.services.getSlackAdapter();
  const body = await args.request.text();

  if (!verifySlackSignature({ adapter, body, request: args.request })) {
    return new Response("Invalid signature", { status: 401 });
  }

  const contentType = args.request.headers.get("content-type") || "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const state = args.services.state ?? args.services.app.state;
    return await handleSlackForm(args.services.app, {
      adapter,
      body,
      botName: args.services.app.config.bot.userName,
      getUserTokenStore: () => getUserTokenStore(args.services),
      // Only a person can click or submit a Slack form.
      isAuthorAllowed: (userId, installation) =>
        isTrustedSlackAuthor(args.services.app, {
          isBot: false,
          state,
          teamId: installation.teamId,
          user: userId,
        }),
      persistMessage: (message, installation, facts) =>
        persistSlackMentionWithLock(args.services.app, {
          adapter,
          facts,
          installation,
          message,
          services: args.services,
          state,
        }),
      queue: args.services.queue,
      state,
      waitUntil: args.waitUntil,
    });
  }

  const json = parseJson(body);
  const channelCreated = slackChannelCreatedEnvelopeSchema.safeParse(json);
  if (channelCreated.success) {
    if (args.services.autoJoinNewChannels) {
      const channelId = channelCreated.data.event.channel.id;
      enqueue(
        args.waitUntil,
        withLogContext({ platform: "slack", destinationName: channelId }, () =>
          joinCreatedSlackChannel(args.services.app, {
            adapter,
            channelId,
            installation: installationFromEnvelope(channelCreated.data),
            state: args.services.state ?? args.services.app.state,
          }).catch((error) => {
            logException(error, "slack.channel.auto_join.failed");
          }),
        ),
      );
    }
    return new Response("ok", { status: 200 });
  }

  const result = slackEventEnvelopeSchema.safeParse(json);
  if (!result.success) {
    return new Response("Invalid JSON", { status: 400 });
  }

  const parsed = result.data;
  if (parsed.type === "url_verification") {
    return Response.json({ challenge: parsed.challenge });
  }

  if (parsed.type === "event_callback") {
    const eventLogContext = slackEventLogContext(parsed.event);
    if (shouldPersistBeforeAck(parsed)) {
      const failureResponse = await withLogContext(
        eventLogContext,
        async () => {
          try {
            await withSpan(
              "slack.message.ingress",
              "slack.message.ingress",
              eventLogContext,
              () =>
                handleSlackEvent({
                  body: parsed,
                  services: args.services,
                }),
              {
                ...slackMessageAttributes(parsed),
                "app.slack.membership": "not_checked",
              },
            );
          } catch (error) {
            // Any failure before durable mailbox append — installation/token
            // resolution, routing-state reads, persistence — must be retryable.
            // Acking 200 here would silently drop the user's message.
            if (error instanceof SlackEventPersistenceError) {
              logException(error.cause, "slack.event.persist.failed");
            } else {
              logException(error, "slack.event.routing.failed");
            }
            return new Response("Slack event handling failed", { status: 503 });
          }
          return undefined;
        },
      );
      if (failureResponse) {
        return failureResponse;
      }
    } else {
      enqueue(
        args.waitUntil,
        withLogContext(eventLogContext, () =>
          handleSlackEvent({
            body: parsed,
            services: args.services,
          }).catch((error) => {
            logException(error, "slack.event.enqueue.failed");
          }),
        ),
      );
    }
  }

  return new Response("ok", { status: 200 });
}
