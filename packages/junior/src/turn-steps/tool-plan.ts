// The plan of main's tools for one step of a core Turn. The step's tools
// make it once, and the step's prompt reads it, so the prompt names the same
// disabled tools and guidance as the tool list that the step sends. Closing
// the step's tools removes it; the weak key also drops a plan whose step's
// tools were never returned, so core never closed them.
import type { AppContext } from "@/app/context-types";
import { planTools, type ToolPlan } from "@/chat/agent/tools";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ActiveMcpCatalogSummary } from "@/chat/tool-support/skill/mcp-tool-summary";
import type { ClaimedTurn } from "@/core/turn/state";

/** Where the app keeps each step's tool plan. */
export type StepToolPlans = Pick<AppContext, "stepToolPlans">;

/**
 * Plans `tools` for the step of `turn`, for its prompt to read with the
 * step's active MCP catalogs.
 */
export function planStepTools(
  app: StepToolPlans,
  turn: ClaimedTurn,
  tools: Record<string, AnyToolDefinition>,
  activeMcpCatalogs: ActiveMcpCatalogSummary[],
): ToolPlan {
  const plan = planTools(tools);
  app.stepToolPlans.set(turn, { ...plan, activeMcpCatalogs });
  return plan;
}

/** Removes the plan of the step of `turn`, when the step's tools close. */
export function forgetStepTools(app: StepToolPlans, turn: ClaimedTurn): void {
  app.stepToolPlans.delete(turn);
}

/**
 * The plan of the step of `turn`, or undefined when the host's tools did not
 * build the step's tools.
 */
export function findStepToolPlan(
  app: StepToolPlans,
  turn: ClaimedTurn,
): ReturnType<StepToolPlans["stepToolPlans"]["get"]> {
  return app.stepToolPlans.get(turn);
}
