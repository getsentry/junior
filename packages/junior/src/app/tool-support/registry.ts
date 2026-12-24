import type { ZodTypeAny } from "zod";
import type { AppContext } from "@/app/context-types";
import { agentTools } from "@/app/tool-support/agent-tools";
import { baseTools } from "@/app/tool-support/base-tools";
import { audioTools, fileTools } from "@/app/tool-support/file-tools";
import {
  personTools,
  statsTools,
  threadTools,
} from "@/app/tool-support/thread-tools";
import { artifactTools } from "@/artifacts/tool-table";
import { automationTools } from "@/automations/tool-table";
import { getStaticPluginToolDefinitions } from "@/chat/plugin-hooks/tools";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { slackTools } from "@/chat/slack/tool-table";
import type { ToolScope, ToolTable } from "@/chat/tool-tables/table";
import type { ToolDefinitionsKey } from "@/chat/tool-runtime/types";
import type { ToolRegistry } from "@/chat/tool-support/definition";
import {
  zodTool,
  type StaticZodToolDefinition,
} from "@/chat/tool-support/zod-tool";
import { inboxTools } from "@/inbox/tool-table";
import { spaceTools } from "@/spaces/tool-table";
import { LISTED_TURN_TOOLS } from "@/threads/kind-behavior";
import { workspaceTools } from "@/workspaces/tool-table";

export const CORE_TOOLS: ToolTable<AppContext> = {
  ...baseTools,
  ...automationTools,
  ...workspaceTools,
  ...personTools,
  ...spaceTools,
  ...threadTools,
  ...fileTools,
  ...artifactTools,
  ...audioTools,
  ...agentTools,
  ...slackTools,
  ...inboxTools<AppContext>(createSlackInboxItemToolServices),
  ...statsTools,
};

export function staticToolDefinitions(
  app: ToolScope["app"],
  { platform }: ToolDefinitionsKey,
): ToolRegistry {
  const scope = { app, platform, listedTools: LISTED_TURN_TOOLS };
  const core: ToolRegistry = {};
  for (const [name, tool] of Object.entries(CORE_TOOLS)) {
    if ("runBuilt" in tool || tool.when?.(scope) === false) continue;
    // ast-grep-ignore: tools-defined-in-tools-dir -- binds a definition from tools/; it defines no tool
    core[name] = zodTool(
      tool.definition(scope) as StaticZodToolDefinition<ZodTypeAny, ZodTypeAny>,
    );
  }
  return { ...core, ...getStaticPluginToolDefinitions(app) };
}
