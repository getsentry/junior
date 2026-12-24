import type { AppContext } from "@/app/context-types";
import { CORE_TOOLS } from "@/app/tool-support/registry";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { getPluginTools } from "@/chat/plugin-hooks/tools";
import type { SkillMetadata } from "@/chat/skill-types";
import { resolveChannelCapabilities } from "@/chat/slack-format/channel-capabilities";
import { planToolExposure } from "@/chat/tool-exposure";
import { getSlackToolContext } from "@/chat/tool-runtime/slack-context";
import {
  withDisabledReason,
  type RunBuiltTool,
  type StaticTool,
  type ToolRun,
} from "@/chat/tool-tables/table";
import type {
  CreateTools,
  CreateToolsOptions,
  ToolHooks,
  ToolRuntimeContext,
} from "@/chat/tool-runtime/types";
import type {
  AnyToolDefinition,
  ToolRegistry,
} from "@/chat/tool-support/definition";

function buildForkTool(
  tool: StaticTool<AppContext> | RunBuiltTool<AppContext>,
  run: ToolRun<AppContext>,
  forkRun: ToolRun<AppContext>,
): AnyToolDefinition | undefined {
  const listed = tool.build(forkRun);
  if (!listed) return undefined;
  const own = "runBuilt" in tool ? tool.build(run) : undefined;
  return (
    own ??
    withDisabledReason(
      listed,
      "This Thread replies on the web, so it cannot use Slack tools.",
    )
  );
}

export function createToolsFor(app: AppContext): CreateTools {
  return (skills, hooks, context, options) =>
    createTools(skills, hooks, { ...context, app }, options);
}

export function createTools(
  availableSkills: SkillMetadata[],
  hooks: ToolHooks = {},
  context: ToolRuntimeContext<AppContext>,
  options: CreateToolsOptions,
) {
  const slack = getSlackToolContext(context);
  const listedTools = context.listedTools ?? context.turnTools;
  const tools: ToolRegistry = {};
  const run: ToolRun<AppContext> = {
    availableSkills,
    hooks,
    context,
    options,
    slack,
    catalog: buildEventCatalog(context.app),
    modelCost: {
      threadId: context.threadId,
      ...(context.turnId ? { turnId: context.turnId } : undefined),
    },
    canSendFilesToActiveThread: Boolean(
      slack?.post
        ? resolveChannelCapabilities(slack.post.locationChannelId).canSendFiles
        : context.attachmentStorage,
    ),
    catalogTools: () => planToolExposure(tools).catalogTools,
  };
  const forkSlack =
    !slack && context.forkPromptLocation
      ? getSlackToolContext({
          ...context,
          location: context.forkPromptLocation,
        })
      : undefined;
  const forkRun = forkSlack && { ...run, slack: forkSlack };
  const platform = slack || forkSlack ? "slack" : "local";
  const scope = { app: context.app, platform, listedTools } as const;

  for (const [key, entry] of Object.entries(CORE_TOOLS)) {
    const when = "runBuilt" in entry ? undefined : entry.when;
    if (when?.(scope) === false) continue;
    const ownStatic =
      !("runBuilt" in entry) &&
      when?.({ ...scope, platform: "local" }) !== false;
    const tool =
      forkRun && !ownStatic
        ? buildForkTool(entry, run, forkRun)
        : entry.build(run);
    if (!tool) continue;
    const name = ("runBuilt" in entry && entry.name) || key;
    tools[name] = withDisabledReason(tool, entry.disabledReason?.(context));
  }

  const pluginTools = getPluginTools(context, options.pluginSandbox);
  for (const [name, pluginTool] of Object.entries(pluginTools)) {
    if (tools[name]) {
      throw new Error(`Plugin tool "${name}" conflicts with a core tool`);
    }
    tools[name] = pluginTool;
  }

  return tools;
}
