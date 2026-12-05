import type { EngineContext } from "@/core/engine-context";
import type { PromptBuildContext } from "@/core/prompt/layout";
import { findTurnInputs } from "@/core/turn/inbox";

/**
 * Whether a step's inputs were steered into a Turn whose prompt already
 * started, as main's mid-Turn steering messages (slack-work.ts:466). An
 * input that wakes a waiting Turn is not steered: main starts a new Turn
 * for it.
 */
export async function readsSteeredInputs(
  deps: Pick<EngineContext, "executor">,
  { turn, inputs }: PromptBuildContext,
): Promise<boolean> {
  if (inputs.length === 0 || turn.resumed) return false;
  const all = await findTurnInputs(deps, turn.turnId);
  return all.length > inputs.length;
}
