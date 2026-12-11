// Persisting one Slack message: its Conversation, its mailbox input, and
// its processing reaction, or the hold of core's reply decision.
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  ThreadImpl as SlackThreadImpl,
  type Message,
  type StateAdapter,
} from "chat";
import {
  holdSubscribedSlackMessage,
  interruptsRunningTurn,
} from "./slack-passive-route";
import type { SlackInteractionInputFacts } from "./slack-interaction-input";
import { SlackEventPersistenceError } from "./slack-event-persistence-error";
import type { ThreadStore } from "@/threads/store";
import {
  normalizeIncomingSlackThreadId,
  withNormalizedSlackThreadId,
} from "@/chat/ingress/message-router";
import {
  startProcessingReaction,
  type ProcessingReaction,
} from "@/chat/providers/slack/processing-reaction";
import { requireSlackDestination } from "@/chat/destination";
import type { SlackInstallationContext } from "@/chat/slack/adapter-context";
import { parseSlackThreadId } from "@/chat/slack/context";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { SlackConversationRoute } from "@/chat/task-execution/slack-metadata";
import type { InboundMessage } from "@/chat/task-execution/state";
import {
  appendAndEnqueueInboundMessage,
  isInboundMessageSaved,
} from "@/chat/task-execution/store";
import type { AppContext } from "@/app/context-types";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { writeThreadTitle } from "@/turn-steps/turn-end-tasks";

/** The message with its thread id normalized, and that thread id. */
export function normalizeMessageSlackThreadId(message: Message): {
  message: Message;
  slackThreadId: string;
} {
  const slackThreadId = normalizeIncomingSlackThreadId(
    message.threadId,
    message,
  );
  return {
    message: withNormalizedSlackThreadId(message, slackThreadId),
    slackThreadId,
  };
}

async function buildSlackThread(args: {
  adapter: SlackAdapter;
  message: Message;
  route: SlackConversationRoute;
  state: StateAdapter;
}): Promise<SlackThreadImpl> {
  const normalized = normalizeMessageSlackThreadId(args.message);
  return new SlackThreadImpl({
    adapter: args.adapter,
    stateAdapter: args.state,
    id: normalized.slackThreadId,
    channelId: args.adapter.channelIdFromThreadId(normalized.slackThreadId),
    channelVisibility: args.adapter.getChannelVisibility(
      normalized.slackThreadId,
    ),
    currentMessage: normalized.message,
    initialMessage: normalized.message,
    isDM: args.adapter.isDM(normalized.slackThreadId),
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
    canonicalSlackThreadId: string;
    /** Claim an unowned thread for the Conversation this message starts. */
    claimAtMs?: number;
    conversationStore?: ThreadStore | undefined;
    installation: SlackInstallationContext;
  },
): Promise<string> {
  // ast-grep-ignore: no-slack-thread-from-conversation-id -- inbound Thread.id
  const providerSlackThread = parseSlackThreadId(args.canonicalSlackThreadId);
  const conversationStore = args.conversationStore ?? app.stores.conversations;
  if (!providerSlackThread) {
    return args.canonicalSlackThreadId;
  }
  const ownerId = await findSlackThreadOwnerId(app, {
    channelId: providerSlackThread.channelId,
    conversationStore,
    teamId: args.installation.teamId ?? "",
    threadTs: providerSlackThread.threadTs,
  });
  if (ownerId) {
    return ownerId;
  }
  if (args.claimAtMs === undefined || !args.installation.teamId) {
    return args.canonicalSlackThreadId;
  }
  // Claim the thread now, not at the first reply. Otherwise another
  // Conversation that posts here first takes the thread, and later replies
  // split between the two.
  return await conversationStore.claimProviderConversation({
    atMs: args.claimAtMs,
    conversationId: args.canonicalSlackThreadId,
    provider: "slack",
    providerConversationId: providerSlackThread.threadTs,
    providerDestinationId: providerSlackThread.channelId,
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
): Promise<{ inbound: InboundMessage; slackThread: SlackThreadImpl }> {
  const slackThread = await buildSlackThread(args);
  return {
    inbound: buildSlackInboundMessage(app, {
      conversationId: args.conversationId,
      installation: args.installation,
      reviewItemChange: args.facts?.reviewItemChange,
      message: args.message,
      receivedAtMs: args.receivedAtMs,
      route: args.route,
      slackThread,
    }),
    slackThread,
  };
}

// Persisting a Slack message appends it, and titles a thread whose request
// ingress answered with no Turn.
export type PersistApp = Parameters<typeof appendAndEnqueueInboundMessage>[0] &
  Parameters<typeof writeThreadTitle>[0];

/**
 * Appends one Slack message to its Conversation's mailbox with its
 * processing reaction, or holds it for core's reply decision.
 */
export async function persistSlackMessage(
  app: PersistApp,
  args: {
    adapter: SlackAdapter;
    facts?: SlackInteractionInputFacts | undefined;
    installation: SlackInstallationContext;
    message: Message;
    conversationStore?: ThreadStore | undefined;
    queue: ThreadWorkQueue;
    receivedAtMs: number;
    route: SlackConversationRoute;
    state: StateAdapter;
    conversationId?: string;
  },
): Promise<void> {
  const canonicalSlackThreadId = normalizeIncomingSlackThreadId(
    args.message.threadId,
    args.message,
  );
  const conversationId =
    args.conversationId ??
    (await resolveSlackConversationId(app, {
      canonicalSlackThreadId,
      ...(args.route === "mention"
        ? { claimAtMs: args.receivedAtMs }
        : undefined),
      conversationStore: args.conversationStore,
      installation: args.installation,
    }));
  const { inbound, slackThread: thread } = await buildSlackInput(app, {
    ...args,
    conversationId,
  });
  // On core, Junior decides after Slack's ack whether to answer a thread
  // message with no mention, as main's worker does.
  // A `!!` reply while a Turn runs steers instead, with main's receipt.
  const turnEngine = await compat__engineFor(app, conversationId, {
    destination: inbound.destination,
  });
  const coreSubscribed = args.route === "subscribed" && turnEngine === "core";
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
      slackThread: thread,
      state: args.state,
      teamId: requireSlackDestination(inbound.destination, "Slack receipt")
        .teamId,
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
    turnEngine,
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
    await writeThreadTitle(app, conversationId);
  }
}
