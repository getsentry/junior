// Delivery of the replies that a step commits while its Turn goes on, before
// the Turn's next step. Main posts each tool-free message before its agent
// asks the model again (src/chat/agent/index.ts:1011-1028, from message_end
// at :1375-1383).
import { and, eq, inArray } from "drizzle-orm";
import { logException } from "@/chat/logging";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import { juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { compat__writeOpenTurnReplies } from "@/delivery/compat__turn-ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import {
  findReplyFailure,
  REPLY_REFUSED_FAILURE_REASON,
} from "@/delivery/reply-failed";
import { publishDeliveryRetry } from "@/delivery/retry";
import type { HostEngineContext } from "./engine-context";

type WithStepContext = NonNullable<AdvanceTurnOptions["withStepContext"]>;

// The wait before the retry message of a send that threw after its step.
const RETRY_DELAY_MS = 1_000;

/**
 * Wraps `withStepContext` so that a step that leaves its Turn open with a
 * pending reply sends the Conversation's replies before the next step. A
 * Turn that ends sends them from its Turn-ended message. When the send
 * throws, the stream's retry message sends them. An open Turn with no
 * Destination gets its replies in the transcript after each step.
 */
export function deliverAfterStep(
  app: Parameters<typeof deliverConversation>[0],
  engineCtx: HostEngineContext,
  args: {
    delivery: Delivery;
    botName: string;
    compat__mainWorkQueue: ConversationWorkQueue;
  },
  withStepContext: WithStepContext,
): WithStepContext {
  return (turn, run) =>
    withStepContext(turn, async () => {
      await failAfterRefusedReply(engineCtx, turn);
      const result = await run();
      await writeOpenTurnReplies(engineCtx, turn, args.botName);
      const [pending] = await engineCtx.executor
        .db()
        .select({ destinationKey: juniorTurnOutbox.destinationKey })
        .from(juniorTurnOutbox)
        .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnOutbox.turnId))
        .where(
          and(
            eq(juniorTurnOutbox.turnId, turn.turnId),
            eq(juniorTurnOutbox.state, "pending"),
            inArray(juniorTurns.state, ["queued", "running"]),
          ),
        )
        .limit(1);
      if (!pending) {
        return result;
      }
      try {
        await deliverConversation(
          app,
          engineCtx,
          turn.conversationId,
          args.delivery,
          args.botName,
          args.compat__mainWorkQueue,
        );
      } catch (error) {
        logException(error, "turn.delivery.failed", {
          "app.turn.id": turn.turnId,
          "gen_ai.conversation.id": turn.conversationId,
        });
        // The retry sends the whole Conversation.
        await publishDeliveryRetry(
          engineCtx,
          {
            conversationId: turn.conversationId,
            destinationKey: pending.destinationKey,
          },
          { delayMs: RETRY_DELAY_MS },
        );
      }
      return result;
    });
}

// A failed write leaves the replies to the Turn-ended message, as the
// step that stored them has committed.
async function writeOpenTurnReplies(
  engineCtx: HostEngineContext,
  turn: { conversationId: string; turnId: string },
  botName: string,
): Promise<void> {
  try {
    await compat__writeOpenTurnReplies(engineCtx, { ...turn, botName });
  } catch (error) {
    logException(error, "turn.open_replies.write_failed", {
      "app.turn.id": turn.turnId,
      "gen_ai.conversation.id": turn.conversationId,
    });
  }
}

/**
 * Fails a Turn that one of its replies was refused for, before its next step
 * reads more input, as main stops the Turn at a failed post. Its unread
 * inputs then get their own Turn.
 */
async function failAfterRefusedReply(
  engineCtx: HostEngineContext,
  turn: { conversationId: string; turnId: string },
): Promise<void> {
  const [refused] = await engineCtx.executor
    .db()
    .select({ id: juniorTurnOutbox.id })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.turnId, turn.turnId),
        eq(juniorTurnOutbox.state, "failed"),
      ),
    )
    .limit(1);
  const failure = refused && (await findReplyFailure(engineCtx, turn));
  if (!failure) return;
  throw new TurnFailedError("A Destination refused a reply of the Turn", {
    failureCode: "step_failed",
    failureReason: REPLY_REFUSED_FAILURE_REASON,
    ...(failure.eventId ? { eventId: failure.eventId } : undefined),
  });
}
