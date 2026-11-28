// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. ACP reads a prompt's replies and end from the
// transcript events that carry main's Turn id. Main's id comes from the
// message id, but a core Turn's id exists only once placement gives the
// prompt's input a Turn, so ACP finds it by the input.
import { and, eq } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox } from "@/db/schema";

/** Where an ACP prompt's answer comes from. */
type PromptTurn =
  | { kind: "turn"; turnId: string }
  /** A stop dropped the input before any Turn took it. */
  | { kind: "dropped" }
  /** The input waits for placement. */
  | { kind: "waiting" };

/**
 * Compat: finds the Turn whose transcript events answer an ACP prompt. With
 * no core Turns, it is main's Turn.
 */
export async function compat__promptTurn(
  coreTurns: Pick<EngineContext, "executor"> | undefined,
  args: { conversationId: string; messageId: string; mainTurnId: string },
): Promise<PromptTurn> {
  if (!coreTurns) {
    return { kind: "turn", turnId: args.mainTurnId };
  }
  const [input] = await coreTurns.executor
    .db()
    .select({
      turnId: juniorTurnInbox.turnId,
      droppedAt: juniorTurnInbox.droppedAt,
    })
    .from(juniorTurnInbox)
    .where(
      and(
        eq(juniorTurnInbox.conversationId, args.conversationId),
        eq(juniorTurnInbox.idempotencyKey, args.messageId),
      ),
    );
  if (input?.turnId) {
    return { kind: "turn", turnId: input.turnId };
  }
  return input?.droppedAt ? { kind: "dropped" } : { kind: "waiting" };
}
