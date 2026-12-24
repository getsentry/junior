import type { EngineContext } from "@/core/engine-context";
import type { PromptBuildContext } from "@/core/prompt/layout";
import { readsFirstTurnInputs } from "@/turn-records/requester";

export async function readsSteeredInputs(
  deps: Pick<EngineContext, "executor">,
  { turn, inputs }: PromptBuildContext,
): Promise<boolean> {
  const inputWake = turn.resumed && turn.resumedFrom.length === 0;
  const nextSlice = turn.attempts > 1;
  if (inputs.length === 0 || inputWake || nextSlice) return false;
  return !(await readsFirstTurnInputs(deps, turn, inputs));
}
