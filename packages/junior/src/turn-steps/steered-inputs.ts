import type { EngineContext } from "@/core/engine-context";
import type { PromptBuildContext } from "@/core/prompt/layout";
import { readsFirstTurnInputs } from "./requester";

/**
 * Whether a step's inputs were steered into a Turn whose prompt already
 * started, as main's mid-Turn steering messages (slack-work.ts:466). An
 * input that wakes a waiting Turn is not steered: main starts a new Turn
 * for it. A Turn that a cleared wait resumes still reads a steered input as
 * steered.
 */
export async function readsSteeredInputs(
  deps: Pick<EngineContext, "executor">,
  { turn, inputs }: PromptBuildContext,
): Promise<boolean> {
  // An input wake resumes the Turn with no cleared reason.
  const inputWake = turn.resumed && turn.resumedFrom.length === 0;
  if (inputs.length === 0 || inputWake) return false;
  // Steered when an input of the Turn is read already. An input can join
  // the Turn after the step's snapshot, so this counts both now.
  return !(await readsFirstTurnInputs(deps, turn, inputs));
}
