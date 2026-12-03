// As on main, a core step that reads new inputs adds one system message
// with the capability sections and deployment sections that differ from
// the kept request prefix, or none. Core Turns have skills, active MCP
// catalogs, tool guidance and script tools so far; Workspaces stay empty.
import type { AppContext } from "@/app/context-types";
import { discoverRunSkills } from "@/chat/agent/skills";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import { requestPrefixUpdate } from "@/chat/pi/agent-history";
import { buildCapabilitySections } from "@/chat/prompt";
import { resolveRequestPrefix } from "@/chat/request-prefix/store";
import {
  loader,
  skip,
  type Fragment,
  type FragmentMessage,
  type Loader,
  type SystemPromptSection,
} from "@/core/prompt/layout";
import type { RequestPrefix } from "@/core/prompt/system-messages";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

// Skill discovery reads the skill roots on disk, and caches them.
const CAPABILITY_SECTIONS_TIMEOUT_MS = 15_000;
const REQUEST_PREFIX_TIMEOUT_MS = 5_000;

function sectionsByName(sections: readonly SystemPromptSection[]) {
  return Object.fromEntries(sections.map(({ name, text }) => [name, text]));
}

/**
 * The loader of the request prefix that the Conversation keeps, for the
 * layout's `prefix`.
 */
export function requestPrefixLoader(
  app: Pick<AppContext, "state" | "stores">,
  sections: readonly SystemPromptSection[],
): Loader<RequestPrefix> {
  return loader(
    "request-prefix",
    async (ctx) =>
      await resolveRequestPrefix(app, ctx.turn.conversationId, {
        sections: sectionsByName(sections),
      }),
    { timeoutMs: REQUEST_PREFIX_TIMEOUT_MS },
  );
}

/**
 * The fragment, first after the history, that changes the kept `prefix`
 * into this deployment's `sections` and the current capability sections.
 */
export function capabilitySectionsFragment(
  app: StepToolPlans &
    Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
  sections: readonly SystemPromptSection[],
  prefix: Loader<RequestPrefix>,
): Fragment<FragmentMessage> {
  const capabilities = loader(
    "capability-sections",
    async (ctx) => {
      const plan = findStepToolPlan(app, ctx.turn);
      return buildCapabilitySections({
        availableSkills: await discoverRunSkills(app, {}),
        activeMcpCatalogs: plan?.activeMcpCatalogs ?? [],
        scriptTools: renderScriptTools(plan?.scriptTools ?? {}),
        toolGuidance: plan?.toolGuidance ?? [],
        workspaces: [],
      });
    },
    { timeoutMs: CAPABILITY_SECTIONS_TIMEOUT_MS },
  );
  return {
    name: "capability-sections",
    loader: capabilities,
    enabled: (ctx) => ctx.inputs.length > 0,
    // The layout's `prefix` always loads, so its value is here too.
    render: (values) => {
      // Core sets the step's time on the message.
      const update = requestPrefixUpdate(
        prefix.valueIn(values),
        values.ctx.history,
        { ...sectionsByName(sections), ...capabilities.valueIn(values) },
        0,
      );
      if (!update) {
        return skip("No system prompt section changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  };
}
