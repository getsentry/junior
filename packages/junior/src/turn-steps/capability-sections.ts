// As on main, a core step that reads new inputs adds one system message
// with the capability sections, deployment sections and tools that differ
// from the kept request prefix, or none. Core Turns have skills, tool
// guidance and script tools so far; the other capability sections stay
// empty until their tools come.
import type { AppContext } from "@/app/context-types";
import { discoverRunSkills } from "@/chat/agent/skills";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import {
  requestPrefixUpdate,
  takesLaterSystemMessages,
} from "@/chat/pi/agent-history";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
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

type PrefixApp = Pick<AppContext, "config" | "state" | "stores">;

function deploymentPrefix(
  sections: readonly SystemPromptSection[],
  tools: RequestPrefix["tools"],
): RequestPrefix {
  return {
    sections: Object.fromEntries(
      sections.map(({ name, text }) => [name, text]),
    ),
    tools,
  };
}

/**
 * The loader of the request prefix that the Conversation keeps, for the
 * layout's `prefix`. A model that takes no later system messages keeps none:
 * Pi would add their sections to the prompt again, not replace them.
 */
export function requestPrefixLoader(
  app: PrefixApp,
  sections: readonly SystemPromptSection[],
): Loader<RequestPrefix> {
  return loader(
    "request-prefix",
    async (ctx) => {
      const current = deploymentPrefix(sections, ctx.tools);
      if (
        !takesLaterSystemMessages(resolveGatewayModel(app.config.bot.modelId))
      ) {
        return current;
      }
      return await resolveRequestPrefix(app, ctx.turn.conversationId, current);
    },
    { timeoutMs: REQUEST_PREFIX_TIMEOUT_MS },
  );
}

/**
 * The fragment, first after the history, that changes the kept `prefix`
 * into this deployment's `sections` and tools and the current capability
 * sections.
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
        activeMcpCatalogs: [],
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
      const current = deploymentPrefix(sections, values.ctx.tools);
      // Core sets the step's time on the message.
      const update = requestPrefixUpdate(
        prefix.valueIn(values),
        values.ctx.history,
        {
          sections: {
            ...current.sections,
            ...capabilities.valueIn(values),
          },
          tools: current.tools,
        },
        0,
      );
      if (!update) {
        return skip("No system prompt section or tool changed");
      }
      const { timestamp: _, ...message } = update;
      return message;
    },
  };
}
