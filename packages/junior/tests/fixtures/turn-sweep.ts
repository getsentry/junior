// The Turn and delivery sweeps for one Turn harness. The database is shared,
// so the sweeps also find other tests' stalled work. Only the harness's own
// messages reach its queue.
import * as z from "zod";
import type { EngineQueue } from "@/core/engine-context";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { sweepTurns } from "@/core/turn/sweep";
import { sweepDeliveries } from "@/delivery/sweep";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { messageTurnId } from "./turn-engine";
import type { TurnHarness } from "./turn-harness";

/** What the sweeps sent for one harness. */
export type SweptMessages = {
  wakes: number;
  /** The Turns of `turnIds` that got a Turn-ended message. */
  ends: string[];
  /** The Destination keys of this Conversation's streams that got a retry. */
  retries: string[];
};

const wakeSchema = z.looseObject({ conversationId: z.string() });
const retrySchema = z.looseObject({
  conversationId: z.string(),
  destinationKey: z.string(),
});

/**
 * Runs the Turn and delivery sweeps and returns the wakes and the retries
 * they sent for the harness's Conversation, and the Turns of `turnIds` they
 * sent a Turn-ended message for.
 */
export async function sweepTurnsOf(
  harness: TurnHarness,
  turnIds: string[],
): Promise<SweptMessages> {
  const sent: SweptMessages = { wakes: 0, ends: [], retries: [] };
  const queue: EngineQueue = {
    messagingSystem: harness.queue.messagingSystem,
    wakeTopic: TURN_WAKE_TOPIC,
    createCallback: (consumer) => harness.queue.createCallback(consumer),
    send: async (topic, payload, options) => {
      if (topic === TURN_WAKE_TOPIC) {
        const { conversationId } = wakeSchema.parse(payload);
        if (conversationId !== harness.conversationId) {
          return {};
        }
        sent.wakes += 1;
      } else if (topic === DELIVERY_RETRY_TOPIC) {
        const { conversationId, destinationKey } = retrySchema.parse(payload);
        if (conversationId !== harness.conversationId) {
          return {};
        }
        sent.retries.push(destinationKey);
      } else {
        const turnId = messageTurnId(payload);
        if (
          topic !== TURN_ENDED_TOPIC ||
          !turnId ||
          !turnIds.includes(turnId)
        ) {
          return {};
        }
        sent.ends.push(turnId);
      }
      return harness.queue.send(topic, payload, options);
    },
  };
  const ctx = {
    executor: harness.engineCtx.executor,
    queue,
    queueSecret: harness.engineCtx.queueSecret,
    log: harness.engineCtx.log,
    tracer: harness.engineCtx.tracer,
  };
  await sweepTurns(ctx);
  await sweepDeliveries(ctx);
  return sent;
}
