import { and, eq, inArray } from "drizzle-orm";
import { logException } from "@/chat/logging";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { AdvanceTurnOptions } from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import { juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { compat__writeOpenTurnReplies } from "@/delivery/compat__turn-ended";
import { deliverThread, type Delivery } from "@/delivery/deliver";
import {
  findReplyFailure,
  REPLY_REFUSED_FAILURE_REASON,
} from "@/delivery/reply-failed";
import { publishDeliveryRetry } from "@/delivery/retry";
import type { HostEngineContext } from "./engine-context";

type WithStepContext = NonNullable<AdvanceTurnOptions["withStepContext"]>;

const RETRY_DELAY_MS = 1_000;

export function deliverAfterStep(
  app: Parameters<typeof deliverThread>[0],
  engineCtx: HostEngineContext,
  args: {
    delivery: Delivery;
    botName: string;
    compat__mainWorkQueue: ThreadWorkQueue;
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
        await deliverThread(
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
