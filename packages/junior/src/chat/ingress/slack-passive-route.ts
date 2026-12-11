// Core's reply decision for a Slack thread message with no mention. As main,
// it comes after Slack's ack and after the thread's open Turn: ingress holds
// the message, and this consumer decides each run of one author's messages
// with main's reply policy. A decided message has a skipped Message or a
// core input, so none is decided twice, and none leaves the list early.
import { Message } from "chat";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { ensureSlackMessageActorIdentity } from "@/chat/services/message-actor-identity";
import { lookupSlackUser } from "@/chat/slack/user";
import { mapBounded } from "@/fan-out";
import { hydrateConversationMessages } from "@/conversations/messages";
import { recordSubscribedReplyRoute } from "@/conversations/projection";
import { completeDecision } from "@/chat/core-model";
import { cancelSubscriptions } from "@/chat/events/store";
import { logWarn } from "@/chat/logging";
import {
  compat__clearHeldMessages,
  compat__markHeldMessage,
} from "@/chat/ingress/compat__passive-held-status";
import { SLACK_PASSIVE_ROUTE_TOPIC } from "@/chat/ingress/slack-passive-route-topic";
import { saveSkippedSlackMessage } from "@/chat/ingress/slack-skipped-message";
import {
  type ProcessingReaction,
  startProcessingReactionForMessage,
} from "@/chat/providers/slack/processing-reaction";
import { SLACK_THREAD_OPTOUT_ACK } from "@/chat/providers/slack/runtime";
import type { QueueConsumer } from "@/queue/contract";
import {
  getMessageTs,
  stripLeadingBotMention,
} from "@/chat/runtime/slack-message";
import {
  combineTurnText,
  type TurnMessageText,
} from "@/chat/runtime/turn-input";
import {
  createSubscribedReplyPolicy,
  type SubscribedReplyDecision,
} from "@/chat/services/subscribed-reply-policy";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack/message/content";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { buildConversationContext } from "@/chat/slack/thread-context";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { withLock } from "@/chat/state/locks";
import {
  inboundMessageSchema,
  type InboundMessage,
} from "@/chat/task-execution/state";
import {
  parseSlackMetadata,
  type SlackConversationMessageMetadata,
} from "@/chat/task-execution/slack-metadata";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import { findWaitingInputs, hasInput } from "@/core/turn/inbox";
import { findOpenTurn, findOpenTurns } from "@/core/turn/state";
import {
  assertRepliesSettled,
  retryWhileRepliesPending,
} from "@/delivery/turn-replies";
import {
  createEngineContext,
  type HostEngineContext,
} from "@/turn-steps/engine-context";
import { appendCoreInboundMessages } from "@/turn-steps/ingress";

type PassiveRouteApp = Pick<
  AppContext,
  | "config"
  | "plugins"
  | "queue"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

// Held messages live as long as main's mailbox keeps a pending message.
const HELD_TTL_MS = 24 * 60 * 60 * 1000;
const HELD_MAX = 100;
// A drain waits this long for the drain that holds the route lock.
const ROUTE_LOCK_WAIT_MS = 30_000;

/** The Conversation whose held messages need a reply decision. */
type PassiveRouteMessage = { conversationId: string };

const passiveRouteMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    traceContext: z
      .object({ trace: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

const passiveRouteTopic = signedTopic<PassiveRouteMessage>({
  topic: SLACK_PASSIVE_ROUTE_TOPIC,
  sign: {
    context: "junior.slack_passive_route.v1",
    schema: passiveRouteMessageSchema,
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("slack.passive_route.queue_message.rejected", attributes),
  attributes: (message) => ({
    "gen_ai.conversation.id": message.conversationId,
  }),
});

function heldKey(conversationId: string): string {
  return `slack:passive-held:${conversationId}`;
}

/**
 * True when a subscribed-thread message is a `!!` interrupt and a Turn runs,
 * so it skips the decision and placement steers it, as main's steering
 * drain takes it. Main decides a `!!` reply with no running Turn.
 */
export async function interruptsRunningTurn(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  inbound: InboundMessage,
): Promise<boolean> {
  if (inbound.delivery !== "interrupt") return false;
  const turns = await findOpenTurns(
    createEngineContext(app),
    inbound.conversationId,
  );
  return turns.some((turn) => turn.started && turn.state !== "waiting");
}

/**
 * Holds a Slack message of a subscribed thread with no mention until the
 * consumer decides whether Junior replies. Call it under the thread's
 * ingress lock, which orders the held messages.
 */
export async function holdSubscribedSlackMessage(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  inbound: InboundMessage,
): Promise<void> {
  const engine = createEngineContext(app);
  const { conversationId, inboundMessageId } = inbound;
  if (
    await hasInput(engine, { conversationId, idempotencyKey: inboundMessageId })
  ) {
    return;
  }
  await app.state.appendToList(heldKey(conversationId), inbound, {
    maxLength: HELD_MAX,
    ttlMs: HELD_TTL_MS,
  });
  await compat__markHeldMessage(app, conversationId);
  await passiveRouteTopic.publish(engine, { conversationId });
}

/**
 * Asks for the reply decision of the messages that a Conversation's Turn
 * held back. Call it once the Turn ended.
 */
export async function routeHeldSlackMessages(
  app: Pick<AppContext, "state">,
  engineCtx: EngineContext,
  conversationId: string,
): Promise<void> {
  if ((await app.state.getList(heldKey(conversationId))).length === 0) return;
  await passiveRouteTopic.publish(engineCtx, { conversationId });
}

/** The queue consumer that decides the held messages of a thread. */
export function slackPassiveRouteConsumer(
  app: PassiveRouteApp,
  engineCtx: HostEngineContext,
): QueueConsumer {
  const policy = createSubscribedReplyPolicy(app, {
    bot: app.config.bot,
    completeDecision: (params) => completeDecision(app, params),
  });
  const consumer = passiveRouteTopic.consumer(engineCtx, async (message) => {
    const routed = await withLock(
      app.state,
      `slack:passive-route:${message.conversationId}`,
      () => routeHeldMessages(app, engineCtx, policy, message),
      { keepAlive: true, waitMs: ROUTE_LOCK_WAIT_MS },
    );
    if (!routed.acquired) {
      throw new Error("Could not acquire the Slack passive route lock");
    }
  });
  return retryWhileRepliesPending(consumer);
}

type HeldMessage = {
  inbound: InboundMessage;
  message: Message;
  saved: SlackConversationMessageMetadata;
  text: TurnMessageText;
};

async function routeHeldMessages(
  app: PassiveRouteApp,
  engineCtx: HostEngineContext,
  policy: ReturnType<typeof createSubscribedReplyPolicy>,
  { conversationId }: PassiveRouteMessage,
): Promise<void> {
  // The Turn's end asks again once its replies are sent, so the decision
  // sees them. An input that waits for its Turn starts one, so it waits too.
  if (await findOpenTurn(engineCtx, conversationId)) return;
  const waiting = await findWaitingInputs(engineCtx, conversationId);
  if (waiting.inputs.length > 0) return;
  // A reply that waits to send throws, and the consumer retries after it.
  await assertRepliesSettled(engineCtx, conversationId);
  const loadConversation = async () => {
    const conversation = coerceThreadConversationState(undefined);
    await hydrateConversationMessages(app, { conversation, conversationId });
    return conversation;
  };
  let conversation = await loadConversation();
  const saved = new Set(conversation.messages.map((message) => message.id));
  const read = await readHeld(app, conversationId);
  const held: HeldMessage[] = [];
  for (const inbound of read) {
    const entry = heldMessage(app, inbound);
    if (saved.has(entry.message.id)) continue;
    // oxlint-disable-next-line no-await-in-loop -- A thread holds few messages.
    if (await isAccepted(engineCtx, inbound)) continue;
    held.push(entry);
  }
  let outcome: BatchOutcome = "skipped";
  const batches = authorBatches(held);
  for (const [index, batch] of batches.entries()) {
    if (outcome === "opted_out") {
      // oxlint-disable-next-line no-await-in-loop -- Save skips in arrival order.
      await skipBatch(app, conversationId, batch, BATCH_OPT_OUT);
    } else {
      // As main's worker, each batch sees the skips saved before it.
      // oxlint-disable-next-line no-await-in-loop -- Decide batches in arrival order.
      if (index > 0) conversation = await loadConversation();
      // oxlint-disable-next-line no-await-in-loop -- Decide batches in arrival order.
      const decision = await decideBatch(app, policy, {
        batch,
        conversationContext: buildConversationContext(conversation, {
          assistantName: app.config.bot.name,
          excludeMessageIds: batch.map((entry) => entry.message.id),
        }).text,
        conversationId,
      });
      // oxlint-disable-next-line no-await-in-loop -- Apply decisions in arrival order.
      outcome = await applyDecision(app, { batch, conversationId, decision });
    }
    // As main's worker, later batches wait for the Turn's reply: its end
    // asks again.
    if (outcome === "replied" && index < batches.length - 1) return;
  }
  await compat__clearHeldMessages(app, conversationId);
  // A message held after the read above waits for the route job that its
  // hold published. Its hold could mark it before the clear, so mark it
  // again: a hold that lands after this read marks it itself.
  const decided = new Set(read.map((inbound) => inbound.inboundMessageId));
  const later = await readHeld(app, conversationId);
  if (later.some((inbound) => !decided.has(inbound.inboundMessageId))) {
    await compat__markHeldMessage(app, conversationId);
  }
}

type BatchOutcome = "opted_out" | "replied" | "skipped";

const BATCH_OPT_OUT: SubscribedReplyDecision = {
  shouldReply: false,
  reason: "thread_opt_out:batch opt-out",
};

async function readHeld(
  app: Pick<AppContext, "state">,
  conversationId: string,
): Promise<InboundMessage[]> {
  const byId = new Map<string, InboundMessage>();
  for (const value of await app.state.getList(heldKey(conversationId))) {
    const inbound = inboundMessageSchema.parse(value);
    byId.set(inbound.inboundMessageId, inbound);
  }
  return [...byId.values()];
}

function heldMessage(
  app: Pick<AppContext, "config" | "slackAdapter">,
  inbound: InboundMessage,
): HeldMessage {
  const saved = parseSlackMetadata(inbound.input.metadata);
  if (!saved) throw new Error("Held Slack message has invalid metadata");
  const message = Message.fromJSON(saved.message);
  // Main's Turn text: no steering override or leading bot mention.
  const content = parseContent(message);
  const userText = stripLeadingBotMention(
    stripLeadingSteeringOverride(content.topLevelText),
    {
      botUserId: app.slackAdapter().botUserId,
      botUserName: app.config.bot.slackUserName,
      stripLeadingSlackMentionToken: Boolean(message.isMention),
    },
  );
  return {
    inbound,
    message,
    saved,
    text: {
      rawText: content.text,
      userText: replaceTopLevelText(content, userText),
    },
  };
}

async function isAccepted(
  engineCtx: HostEngineContext,
  inbound: InboundMessage,
): Promise<boolean> {
  return await hasInput(engineCtx, {
    conversationId: inbound.conversationId,
    idempotencyKey: inbound.inboundMessageId,
  });
}

// As main's worker, one batch is a run of messages from one author.
function authorBatches(held: readonly HeldMessage[]): HeldMessage[][] {
  const batches: HeldMessage[][] = [];
  for (const entry of held) {
    const last = batches.at(-1);
    if (
      last &&
      last[0]!.inbound.input.authorId === entry.inbound.input.authorId
    ) {
      last.push(entry);
    } else {
      batches.push([entry]);
    }
  }
  return batches;
}

async function decideBatch(
  app: PassiveRouteApp,
  policy: ReturnType<typeof createSubscribedReplyPolicy>,
  args: {
    batch: HeldMessage[];
    conversationContext: string | undefined;
    conversationId: string;
  },
): Promise<SubscribedReplyDecision> {
  const { batch, conversationId } = args;
  const first = batch[0]!;
  const latest = batch.at(-1)!;
  const text = combineTurnText(
    batch.slice(0, -1).map((entry) => entry.text),
    latest.text,
  );
  const decision = await policy({
    rawText: text.rawText,
    text: text.userText,
    conversationContext: args.conversationContext,
    hasAttachments: batch.some((entry) => entry.message.attachments.length > 0),
    context: {
      conversationId,
      slackThreadId: first.saved.thread.id,
      actorId: first.message.author.userId,
      channelId: first.saved.thread.channelId,
    },
  });
  if (decision.costUsd !== undefined) {
    await recordSubscribedReplyRoute(app, {
      conversationId,
      costUsd: decision.costUsd,
      reason: decision.reason,
      runId: latest.inbound.inboundMessageId,
      shouldReply: decision.shouldReply,
      ...(decision.shouldUnsubscribe !== undefined
        ? { shouldUnsubscribe: decision.shouldUnsubscribe }
        : undefined),
    });
  }
  return decision;
}

async function applyDecision(
  app: PassiveRouteApp,
  args: {
    batch: HeldMessage[];
    conversationId: string;
    decision: SubscribedReplyDecision;
  },
): Promise<BatchOutcome> {
  const { batch, conversationId, decision } = args;
  if (decision.shouldUnsubscribe) {
    await optOut(app, conversationId, batch[0]!.saved);
    await skipBatch(app, conversationId, batch, decision);
    return "opted_out";
  }
  if (!decision.shouldReply) {
    await skipBatch(app, conversationId, batch, decision);
    return "skipped";
  }
  await acceptBatch(app, batch);
  return "replied";
}

async function skipBatch(
  app: Pick<AppContext, "config" | "slackUsers" | "stores">,
  conversationId: string,
  batch: readonly HeldMessage[],
  decision: SubscribedReplyDecision,
): Promise<void> {
  for (const entry of batch) {
    // As main's worker, the skipped Message names its author with their
    // Slack profile.
    const { destination } = entry.inbound;
    if (destination?.platform === "slack" && entry.message.author.userId) {
      // oxlint-disable-next-line no-await-in-loop -- Save skips in arrival order.
      await ensureSlackMessageActorIdentity(
        entry.message,
        destination.teamId,
        (teamId, userId) => lookupSlackUser(app, teamId, userId),
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- Save skips in arrival order.
    await saveSkippedSlackMessage(app, {
      conversationId,
      message: entry.message,
      skippedReason: decision.reason,
    });
  }
}

// As main's opt-out: end the thread's Watches, leave it, and say so.
async function optOut(
  app: PassiveRouteApp,
  conversationId: string,
  saved: SlackConversationMessageMetadata,
): Promise<void> {
  await cancelSubscriptions(app, { conversationId });
  await app.state.unsubscribe(saved.thread.id);
  const adapter = app.slackAdapter();
  await runWithSlackInstallation(app, {
    adapter,
    installation: saved.installation ?? {},
    task: () => adapter.postMessage(saved.thread.id, SLACK_THREAD_OPTOUT_ACK),
  });
}

// As a mention at ingress: the processing reactions, then the core inputs,
// woken once, so the batch gets one Turn.
async function acceptBatch(
  app: PassiveRouteApp,
  batch: readonly HeldMessage[],
): Promise<void> {
  const adapter = app.slackAdapter();
  const started: { entry: HeldMessage; reaction: ProcessingReaction }[] = [];
  for (const entry of batch) {
    const messageTs = getMessageTs(entry.message);
    if (!messageTs || entry.message.author.isMe) continue;
    // oxlint-disable-next-line no-await-in-loop -- React in arrival order.
    const reaction = await runWithSlackInstallation(app, {
      adapter,
      installation: entry.saved.installation ?? {},
      task: () =>
        startProcessingReactionForMessage(app, {
          channelId: entry.saved.thread.channelId,
          timestamp: messageTs,
          timeoutMs: 1_000,
        }),
    });
    started.push({ entry, reaction });
  }
  try {
    await appendCoreInboundMessages(
      app,
      batch.map((entry) => entry.inbound),
      {
        conversationStore: app.stores.conversations,
        slackBotUserId: adapter.botUserId,
        slackReceipt: true,
      },
    );
  } catch (error) {
    // No Turn receipt settles them, and the retry can skip the messages.
    await mapBounded(started, ({ entry, reaction }) =>
      runWithSlackInstallation(app, {
        adapter,
        installation: entry.saved.installation ?? {},
        task: () => reaction.stop(),
      }),
    );
    throw error;
  }
}
