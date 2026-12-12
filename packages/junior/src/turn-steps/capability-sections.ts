// The capability sections of a core Turn: main's named system prompt
// sections that list what the model can use now, such as `<available-skills>`,
// and a fork's update to its source's system prompt.
// As on main, a step that reads new inputs adds one system message with only
// the sections that changed, or none.
import type { AppContext } from "@/app/context-types";
import { discoverRunSkills } from "@/chat/agent/skills";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import { systemSectionsUpdate } from "@/chat/pi/agent-history";
import { buildCapabilitySections } from "@/chat/prompt";
import { listWorkspaces } from "@/workspaces/store";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

// Skill discovery reads the skill roots on disk, and caches them.
const CAPABILITY_SECTIONS_TIMEOUT_MS = 15_000;

/** The capability sections fragment, first after the history. */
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
      // Core sets the step's time on the message.
      const update = systemSectionsUpdate(history, sections, 0, base);
      if (!update) {
        return skip("No capability section changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  });
}
