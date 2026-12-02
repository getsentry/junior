import type { AppContext } from "@/app/context-types";
// The capability sections of a core Turn: main's named system prompt
// sections that list what the model can use now, such as `<available-skills>`.
// As on main, a step that reads new inputs adds one system message with only
// the sections that changed, or none. Core Turns have skills and the step's
// tool guidance so far; the other sections stay empty until their tools come.
import { discoverRunSkills } from "@/chat/agent/skills";
import { systemSectionsUpdate } from "@/chat/pi/agent-history";
import { buildCapabilitySections } from "@/chat/prompt";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

// Skill discovery reads the skill roots on disk, and caches them.
const CAPABILITY_SECTIONS_TIMEOUT_MS = 15_000;

/** The capability sections fragment, first after the history. */
export function capabilitySectionsFragment(
  app: StepToolPlans &
    Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
) {
  return fragment("capability-sections", {
    loader: loader(
      "capability-sections",
      async (ctx) =>
        buildCapabilitySections({
          availableSkills: await discoverRunSkills(app, {}),
          activeMcpCatalogs: [],
          scriptTools: "",
          toolGuidance: findStepToolPlan(app, ctx.turn)?.toolGuidance ?? [],
          workspaces: [],
        }),
      { timeoutMs: CAPABILITY_SECTIONS_TIMEOUT_MS },
    ),
    enabled: (ctx) => ctx.inputs.length > 0,
    format: (sections, { history }) => {
      // Core sets the step's time on the message.
      const update = systemSectionsUpdate(history, sections, 0);
      if (!update) {
        return skip("No capability section changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  });
}
