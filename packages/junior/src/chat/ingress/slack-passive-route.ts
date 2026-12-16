import { Message } from "chat";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { ensureSlackMessageActorIdentity } from "@/chat/services/message-actor-identity";
import { lookupSlackUser } from "@/chat/slack/user";
import { mapBounded } from "@/fan-out";
import { hydrateThreadMessages } from "@/threads/messages";
import { recordSubscribedReplyRoute } from "@/threads/projection";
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
import {
  leadSession,
  setLeadStatus,
} from "@/chat/providers/slack/lead-signals";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack/message/content";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { buildThreadContext } from "@/chat/slack/thread-context";
import { coerceThreadState } from "@/chat/state/thread";
import { withLock } from "@/chat/state/locks";
import {
  inboundMessageSchema,
  type InboundMessage,
} from "@/chat/task-execution/state";
import {
  parseSlackMetadata,
  type SlackMessageMetadata,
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

const HELD_TTL_MS = 24 * 60 * 60 * 1000;
const HELD_MAX = 100;
const ROUTE_LOCK_WAIT_MS = 30_000;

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

function heldKey(threadId: string): string {
  return `slack:passive-held:${threadId}`;
}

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

export async function routeHeldSlackMessages(
  app: Pick<AppContext, "state">,
  engineCtx: EngineContext,
  threadId: string,
): Promise<void> {
  if ((await app.state.getList(heldKey(threadId))).length === 0) return;
  await passiveRouteTopic.publish(engineCtx, { conversationId: threadId });
}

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
  saved: SlackMessageMetadata;
  text: TurnMessageText;
};

async function routeHeldMessages(
  app: PassiveRouteApp,
  engineCtx: HostEngineContext,
  policy: ReturnType<typeof createSubscribedReplyPolicy>,
  { conversationId }: PassiveRouteMessage,
): Promise<void> {
  if (await findOpenTurn(engineCtx, conversationId)) return;
  const waiting = await findWaitingInputs(engineCtx, conversationId);
  if (waiting.inputs.length > 0) return;
  await assertRepliesSettled(engineCtx, conversationId);
  const loadThread = async () => {
    const thread = coerceThreadState(undefined);
    await hydrateThreadMessages(app, { conversation: thread, conversationId });
    return thread;
  };
  let thread = await loadThread();
  const saved = new Set(thread.messages.map((message) => message.id));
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
      // oxlint-disable-next-line no-await-in-loop -- Decide batches in arrival order.
      if (index > 0) thread = await loadThread();
      // oxlint-disable-next-line no-await-in-loop -- Decide batches in arrival order.
      const decision = await decideBatch(app, policy, {
        batch,
        conversationContext: buildThreadContext(thread, {
          assistantName: app.config.bot.name,
          excludeMessageIds: batch.map((entry) => entry.message.id),
        }).text,
        conversationId,
      });
      // oxlint-disable-next-line no-await-in-loop -- Apply decisions in arrival order.
      outcome = await applyDecision(app, { batch, conversationId, decision });
    }
    if (outcome === "replied" && index < batches.length - 1) return;
  }
  await compat__clearHeldMessages(app, conversationId);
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
  threadId: string,
): Promise<InboundMessage[]> {
  const byId = new Map<string, InboundMessage>();
  for (const value of await app.state.getList(heldKey(threadId))) {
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
  threadId: string,
  batch: readonly HeldMessage[],
  decision: SubscribedReplyDecision,
): Promise<void> {
  for (const entry of batch) {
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
      conversationId: threadId,
      message: entry.message,
      skippedReason: decision.reason,
    });
  }
}

async function optOut(
  app: PassiveRouteApp,
  threadId: string,
  saved: SlackMessageMetadata,
): Promise<void> {
  await cancelSubscriptions(app, { conversationId: threadId });
  await app.state.unsubscribe(saved.thread.id);
  const adapter = app.slackAdapter();
  await runWithSlackInstallation(app, {
    adapter,
    installation: saved.installation ?? {},
    task: () => adapter.postMessage(saved.thread.id, SLACK_THREAD_OPTOUT_ACK),
  });
}

async function acceptBatch(
  app: PassiveRouteApp,
  batch: readonly HeldMessage[],
): Promise<void> {
  const adapter = app.slackAdapter();
  const first = batch[0]!;
  const session = await leadSession(
    app,
    first.inbound.conversationId,
    first.message,
  );
  const started: { entry: HeldMessage; reaction: ProcessingReaction }[] = [];
  for (const entry of batch) {
    const messageTs = getMessageTs(entry.message);
    if (
      !messageTs ||
      entry.message.author.isMe ||
      (session && entry.message.author.isBot)
    )
      continue;
    // oxlint-disable-next-line no-await-in-loop -- React in arrival order.
    const reaction = await runWithSlackInstallation(app, {
      adapter,
      installation: entry.saved.installation ?? {},
      task: async () => {
        const [reaction] = await Promise.all([
          startProcessingReactionForMessage(app, {
            channelId: entry.saved.thread.channelId,
            timestamp: messageTs,
            timeoutMs: 1_000,
          }),
          session && !started.length
            ? setLeadStatus(app, session, "processing")
            : undefined,
        ]);
        return reaction;
      },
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
    await mapBounded(started, ({ entry, reaction }) =>
      runWithSlackInstallation(app, {
        adapter,
        installation: entry.saved.installation ?? {},
        task: async () => {
          await reaction.stop();
          if (session && started[0]?.entry === entry)
            await setLeadStatus(app, session, "active");
        },
      }),
    );
    throw error;
  }
}
