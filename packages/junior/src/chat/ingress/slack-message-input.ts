// Persisting one Slack message: its Conversation, its mailbox input, and
// its processing reaction, or the hold of core's reply decision.
import type { SlackAdapter } from "@chat-adapter/slack";
import { ThreadImpl, type Message, type StateAdapter } from "chat";
import {
  holdSubscribedSlackMessage,
  interruptsRunningTurn,
} from "./slack-passive-route";
import type { SlackInteractionInputFacts } from "./slack-interaction-input";
import { SlackEventPersistenceError } from "./slack-event-persistence-error";
import type { ConversationStore } from "@/chat/conversations/store";
import {
  normalizeIncomingSlackThreadId,
  withNormalizedThreadId,
} from "@/chat/ingress/message-router";
import {
  startProcessingReaction,
  type ProcessingReaction,
} from "@/chat/providers/slack/processing-reaction";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import type { MessageContent } from "@/chat/slack/message/content";
import { parseSlackThreadId } from "@/chat/slack/context";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { SlackConversationRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import {
  appendAndEnqueueInboundMessage,
  isInboundMessageSaved,
} from "@/chat/task-execution/store";
import type { AppContext } from "@/app/context-types";
import { writeConversationTitle } from "@/turn-steps/turn-end-tasks";

/** The message with its thread id normalized, and that thread id. */
export function normalizeMessageThreadId(message: Message): {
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

/**
 * The Conversation of a Slack thread: its owner, or the thread itself.
 * With `claimAtMs`, it claims an unowned thread for that Conversation.
 */
export async function resolveSlackConversationId(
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
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- inbound Thread.id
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
export async function buildSlackInput(
  app: Pick<AppContext, "config">,
  args: {
    adapter: SlackAdapter;
    conversationId: string;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    receivedAtMs: number;
    route: SlackConversationRoute;
    state: StateAdapter;
  },
): Promise<{ inbound: InboundMessage; thread: ThreadImpl }> {
  const thread = await buildThread(args);
  return {
    inbound: buildSlackInboundMessage(app, {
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
export type PersistApp = Parameters<typeof appendAndEnqueueInboundMessage>[0] &
  Parameters<typeof writeConversationTitle>[0];

/**
 * Appends one Slack message to its Conversation's mailbox with its
 * processing reaction, or holds it for core's reply decision.
 */
export async function persistSlackMessage(
  app: PersistApp,
  args: {
    adapter: SlackAdapter;
    /** The content of `message`, when the caller parsed it. */
    content?: MessageContent | undefined;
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
  const { inbound, thread } = await buildSlackInput(app, {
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
    // Ingress is serialized per thread. React before publishing new input
    // so neither a fast worker nor a duplicate delivery can leave a stale
    // reaction.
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
    slackContent: args.content,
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
