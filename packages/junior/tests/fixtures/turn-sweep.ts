import * as z from "zod";
import type { EngineQueue } from "@/core/engine-context";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { sweepTurns } from "@/core/turn/sweep";
import { sweepDeliveries } from "@/delivery/sweep";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { messageTurnId } from "./turn-engine";
import type { TurnHarness } from "./turn-harness";

export type SweptMessages = {
  wakes: number;
  ends: string[];
  retries: string[];
};

const wakeSchema = z.looseObject({ threadId: z.string() });
const retrySchema = z.looseObject({
  threadId: z.string(),
  destinationKey: z.string(),
});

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
        const { threadId } = wakeSchema.parse(payload);
        if (threadId !== harness.threadId) {
          return {};
        }
        sent.wakes += 1;
      } else if (topic === DELIVERY_RETRY_TOPIC) {
        const { threadId, destinationKey } = retrySchema.parse(payload);
        if (threadId !== harness.threadId) {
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
    recordTurnsChanged: harness.engineCtx.recordTurnsChanged,
    recordInputsTaken: harness.engineCtx.recordInputsTaken,
  };
  await sweepTurns(ctx);
  await sweepDeliveries(ctx);
  return sent;
}
