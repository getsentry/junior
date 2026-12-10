// The queue message that says a core Turn settled: the Turn-ended consumer
// sent its replies, or gave them up, and wrote main's end event. The steps
// that read those, such as Slack receipts, the work after a Turn and an
// Automation run's dispatch outcome, read this message, so they run once
// their input exists instead of retrying until it does.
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
        conversationId: z.string().min(1),
        turnId: z.string().min(1),
        traceContext: z
          .object({ trace: z.string().min(1) })
          .strict()
          .optional(),
      })
      .strict(),
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.turnId,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("turn.settled.queue_message.rejected", attributes),
  attributes: (message) => ({
    "app.turn.id": message.turnId,
    "gen_ai.conversation.id": message.conversationId,
  }),
});

/**
 * Sends the message that the Turn settled. A rerun of the Turn-ended work
 * sends it again with the same key, and each reader is safe to run twice.
 */
export async function publishTurnSettled(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await turnSettledTopic.publish(
    ctx,
    { conversationId: message.conversationId, turnId: message.turnId },
    { idempotencyKey: `turn-settled:${message.turnId}` },
  );
}

/** Reads the messages that a Turn settled, and calls `handle` for each. */
export function readTurnSettledMessages(
  ctx: Pick<
    EngineContext,
    "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  handle: HandleTurnEnded,
): QueueConsumer {
  return turnSettledTopic.consumer(ctx, (message, metadata) =>
    handle(
      { conversationId: message.conversationId, turnId: message.turnId },
      metadata,
    ),
  );
}
