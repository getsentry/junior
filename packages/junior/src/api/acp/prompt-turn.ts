import { and, eq } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";

type PromptTurn =
  | { kind: "turn"; turnId: string; waiting: boolean }
  | { kind: "cancelled" }
  | { kind: "waiting" };

export async function promptTurn(
  coreTurns: Pick<EngineContext, "executor">,
  args: { threadId: string; messageId: string },
): Promise<PromptTurn> {
  const [input] = await coreTurns.executor
    .db()
    .select({
      turnId: juniorTurnInbox.turnId,
      droppedAt: juniorTurnInbox.droppedAt,
      turnState: juniorTurns.state,
      turnStartedAt: juniorTurns.startedAt,
    })
    .from(juniorTurnInbox)
    .leftJoin(juniorTurns, eq(juniorTurns.id, juniorTurnInbox.turnId))
    .where(
      and(
        eq(juniorTurnInbox.threadId, args.threadId),
        eq(juniorTurnInbox.idempotencyKey, args.messageId),
      ),
    );
  if (!input) {
    return { kind: "waiting" };
  }
  if (input.turnState === "cancelled" && !input.turnStartedAt) {
    return { kind: "cancelled" };
  }
  if (input.turnId) {
    return {
      kind: "turn",
      turnId: input.turnId,
      waiting: input.turnState === "waiting",
    };
  }
  return input.droppedAt ? { kind: "cancelled" } : { kind: "waiting" };
}
