import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import { discoverRunSkills } from "@/chat/agent/skills";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import { systemSectionsUpdate } from "@/chat/pi/agent-history";
import { buildCapabilitySections } from "@/chat/prompt";
import { listWorkspaces } from "@/chat/sandbox/workspaces/store";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

const CAPABILITY_SECTIONS_TIMEOUT_MS = 15_000;

export function capabilitySectionsFragment(
  app: StepToolPlans &
    Pick<BaseContext, "config" | "paths" | "sql"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
) {
  return fragment("capability-sections", {
    loader: loader(
      "capability-sections",
      async (ctx) => {
        const plan = findStepToolPlan(app, ctx.turn);
        const [availableSkills, workspaces] = await Promise.all([
          discoverRunSkills(app, {}),
          listWorkspaces(app.sql.db()),
        ]);
        return buildCapabilitySections({
          availableSkills,
          activeMcpCatalogs: plan?.activeMcpCatalogs ?? [],
          scriptTools: renderScriptTools(plan?.scriptTools ?? {}),
          toolGuidance: plan?.toolGuidance ?? [],
          workspaces,
          repliesOnWeb: plan?.repliesOnWeb ?? false,
        });
      },
      { timeoutMs: CAPABILITY_SECTIONS_TIMEOUT_MS },
    ),
    enabled: ({ inputs, turn }) =>
      inputs.length > 0 || turn.resumedFrom.length > 0,
    format: (sections, { history }) => {
      const update = systemSectionsUpdate(history, sections, 0);
      if (!update) {
        return skip("No capability section changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  });
}
