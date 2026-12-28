import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import {
  staticTool,
  toolTable,
  type StaticTool,
} from "@/chat/tool-tables/table";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { StaticZodToolDefinition } from "@/chat/tool-support/zod-tool";
import { workspaceProviderNames } from "./tool-support";
import {
  createWorkspaceTool,
  createWorkspaceToolDefinition,
} from "./tools/create";
import {
  createDeleteWorkspaceTool,
  deleteWorkspaceToolDefinition,
} from "./tools/delete";
import {
  createListWorkspacesTool,
  listWorkspacesToolDefinition,
} from "./tools/list";
import {
  createSwitchWorkspaceTool,
  switchWorkspaceToolDefinition,
} from "./tools/switch";
import {
  createUpdateWorkspaceTool,
  updateWorkspaceToolDefinition,
} from "./tools/update";

type ProviderNames = [string, ...string[]];

function workspaceWriteTool(
  definition: (providers: ProviderNames) => StaticZodToolDefinition,
  build: (app: EngineAppContext, providers: ProviderNames) => AnyToolDefinition,
): StaticTool {
  return {
    when: ({ app }) => workspaceProviderNames(app) !== undefined,
    definition: ({ app }) => definition(workspaceProviderNames(app)!),
    build: ({ context: { app, workspaces } }) => {
      const providers = workspaceProviderNames(app);
      return workspaces && providers ? build(app, providers) : undefined;
    },
  };
}

export const workspaceTools = toolTable({
  createWorkspace: workspaceWriteTool(
    createWorkspaceToolDefinition,
    createWorkspaceTool,
  ),
  updateWorkspace: workspaceWriteTool(
    updateWorkspaceToolDefinition,
    createUpdateWorkspaceTool,
  ),
  deleteWorkspace: workspaceWriteTool(
    () => deleteWorkspaceToolDefinition,
    createDeleteWorkspaceTool,
  ),
  listWorkspaces: staticTool(
    listWorkspacesToolDefinition,
    ({ context: { app, workspaces } }) =>
      workspaces ? createListWorkspacesTool(app, workspaces) : undefined,
  ),
  switchWorkspace: staticTool(
    switchWorkspaceToolDefinition,
    ({ context: { app, threadId, workspaces } }) =>
      workspaces
        ? createSwitchWorkspaceTool(app, { threadId, workspaces })
        : undefined,
  ),
});
