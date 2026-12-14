import { and, eq } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";

type PromptTurn =
  | { kind: "turn"; turnId: string }
  | { kind: "cancelled" }
  | { kind: "waiting" };

export async function compat__promptTurn(
  coreTurns: Pick<EngineContext, "executor"> | undefined,
  args: { conversationId: string; messageId: string; mainTurnId: string },
): Promise<PromptTurn> {
  const main = { kind: "turn", turnId: args.mainTurnId } as const;
  if (!coreTurns) {
    return main;
  }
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
        eq(juniorTurnInbox.conversationId, args.conversationId),
        eq(juniorTurnInbox.idempotencyKey, args.messageId),
      ),
    );
  if (!input) {
    return main;
  }
  if (input.turnState === "cancelled" && !input.turnStartedAt) {
    return { kind: "cancelled" };
  }
  if (input.turnId) {
    return { kind: "turn", turnId: input.turnId };
  }
  return input.droppedAt ? { kind: "cancelled" } : { kind: "waiting" };
}
