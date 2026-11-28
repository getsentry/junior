// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. ACP reads a prompt's replies and end from the
// transcript events that carry main's Turn id. Main's id comes from the
// message id, but a core Turn's id exists only once placement gives the
// prompt's input a Turn, so ACP finds it by the input.
import type { EngineContext } from "@/core/engine-context";
import { findInputTurn } from "@/core/turn/inbox";

/**
 * Compat: returns the Turn whose transcript events answer an ACP prompt.
 * With core Turns, undefined while the prompt's input waits for placement.
 */
export async function compat__promptTurnId(
  coreTurns: Pick<EngineContext, "executor"> | undefined,
  args: { conversationId: string; messageId: string; mainTurnId: string },
): Promise<string | undefined> {
  if (!coreTurns) {
    return args.mainTurnId;
  }
  const turn = await findInputTurn(coreTurns, {
    conversationId: args.conversationId,
    idempotencyKey: args.messageId,
  });
  return turn?.turnId;
}
