import type { TurnStepsContext } from "@/chat/core-hooks/engine-app-context";
import { planTools } from "@/chat/agent/tools";
import type { ToolPlan } from "@/chat/tool-exposure";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ClaimedTurn } from "@/core/turn/state";

export type StepToolPlans = Pick<TurnStepsContext, "stepToolPlans">;

type StepToolPlan = NonNullable<
  ReturnType<StepToolPlans["stepToolPlans"]["get"]>
>;

export function planStepTools(
  app: StepToolPlans,
  turn: ClaimedTurn,
  tools: Record<string, AnyToolDefinition>,
  step: Omit<StepToolPlan, keyof ToolPlan>,
): ToolPlan {
  const plan = planTools(tools);
  app.stepToolPlans.set(turn, { ...plan, ...step });
  return plan;
}

export function forgetStepTools(app: StepToolPlans, turn: ClaimedTurn): void {
  app.stepToolPlans.delete(turn);
}

export function findStepToolPlan(
  app: StepToolPlans,
  turn: ClaimedTurn,
): ReturnType<StepToolPlans["stepToolPlans"]["get"]> {
  return app.stepToolPlans.get(turn);
}
