import type { AppContext } from "@/app/context-types";
import { discoverRunSkills } from "@/chat/agent/skills";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import { systemSectionsUpdate } from "@/chat/pi/agent-history";
import { buildCapabilitySections } from "@/chat/prompt";
import { listWorkspaces } from "@/workspaces/store";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

const CAPABILITY_SECTIONS_TIMEOUT_MS = 15_000;

export function capabilitySectionsFragment(
  app: StepToolPlans &
    Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery" | "sql">,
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
        return {
          sections: {
            ...buildCapabilitySections({
              availableSkills,
              activeMcpCatalogs: plan?.activeMcpCatalogs ?? [],
              scriptTools: renderScriptTools(plan?.scriptTools ?? {}),
              toolGuidance: plan?.toolGuidance ?? [],
              workspaces,
            }),
            ...plan?.prompt.sections,
          },
          base: plan?.prompt.baseSections ?? {},
        };
      },
      { timeoutMs: CAPABILITY_SECTIONS_TIMEOUT_MS },
    ),
    enabled: (ctx) => ctx.inputs.length > 0,
    format: ({ sections, base }, { history }) => {
      const update = systemSectionsUpdate(history, sections, 0, base);
      if (!update) {
        return skip("No capability section changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  });
}
