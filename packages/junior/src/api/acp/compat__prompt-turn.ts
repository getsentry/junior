// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. ACP reads a prompt's replies and end from the
// transcript events that carry main's Turn id. Main's id comes from the
// message id, but a core Turn's id exists only once placement gives the
// prompt's input a Turn, so ACP finds it by the input.
import { and, eq } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";

/** Where an ACP prompt's answer comes from. */
type PromptTurn =
  | { kind: "turn"; turnId: string }
  /** A stop ended the input before any Turn ran it. */
  | { kind: "cancelled" }
  /** The input waits for placement. */
  | { kind: "waiting" };

/**
 * Compat: finds the Turn whose transcript events answer an ACP prompt. With
 * no core Turns, or no core input for the prompt, it is main's Turn.
 */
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
  // Main's mailbox took the prompt before the core Turn engine was on.
  if (!input) {
    return main;
  }
  // A Turn that never started writes no end event, so a stop that cancels
  // it ends the prompt here.
  if (input.turnState === "cancelled" && !input.turnStartedAt) {
    return { kind: "cancelled" };
  }
  if (input.turnId) {
    return { kind: "turn", turnId: input.turnId };
  }
  return input.droppedAt ? { kind: "cancelled" } : { kind: "waiting" };
}
