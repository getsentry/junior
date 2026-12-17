import * as z from "zod";
import { logWarn } from "@/chat/logging";
import type { QueueConsumer } from "@/queue/contract";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import type { HandleTurnEnded, TurnEndedMessage } from "@/core/turn/ended";
import { TURN_SETTLED_TOPIC } from "./turn-settled-topic";

const turnSettledTopic = signedTopic<TurnEndedMessage>({
  topic: TURN_SETTLED_TOPIC,
  sign: {
    context: "junior.turn_settled.v1",
    schema: z
      .object({
        threadId: z.string().min(1),
        turnId: z.string().min(1),
        traceContext: z
          .object({ trace: z.string().min(1) })
          .strict()
          .optional(),
      })
      .strict(),
    signatureVersion: "v1",
    parts: (message) => [
      message.threadId,
      message.turnId,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("turn.settled.queue_message.rejected", attributes),
  attributes: (message) => ({
    "app.turn.id": message.turnId,
    "gen_ai.conversation.id": message.threadId,
  }),
});

export async function publishTurnSettled(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await turnSettledTopic.publish(
    ctx,
    { threadId: message.threadId, turnId: message.turnId },
    { idempotencyKey: `turn-settled:${message.turnId}` },
  );
}

export function readTurnSettledMessages(
  ctx: Pick<
    EngineContext,
    "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  handle: HandleTurnEnded,
): QueueConsumer {
  return turnSettledTopic.consumer(ctx, (message, metadata) =>
    handle({ threadId: message.threadId, turnId: message.turnId }, metadata),
  );
}
