import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createWorkspace } from "@/chat/sandbox/workspaces/store";
import {
  describeWorkspaceWrite,
  prepareWorkspaceWriteArguments,
  workspaceSchema,
  workspaceView,
  workspaceWrite,
  workspaceWriteInput,
  workspaceWriteSchemas,
  WORKSPACES_TOOL_SOURCE,
} from "../tool-support";

export function createWorkspaceToolDefinition(
  providers: [string, ...string[]],
) {
  const { providerNames, workspaceInputSchema } =
    workspaceWriteSchemas(providers);
  return zodToolDefinition({
    exposure: "deferred",
    source: WORKSPACES_TOOL_SOURCE,
    approvalMode: "review",
    describeProposal: (input) => describeWorkspaceWrite("Create", input),
    guardian: ({ name }) => ({
      target: { ref: `Workspace ${name}`, audience: "internal" },
    }),
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: `Create an install-wide Workspace recipe. Repository providers: ${providerNames}. The Workspace becomes available to future conversations.`,
    inputSchema: workspaceInputSchema,
    prepareArguments: prepareWorkspaceWriteArguments,
    outputSchema: juniorToolOutputSchema.extend({
      workspace: workspaceSchema,
    }),
  });
}

export function createWorkspaceTool(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  providers: [string, ...string[]],
) {
  return zodTool({
    ...createWorkspaceToolDefinition(providers),
    async execute(input) {
      const workspace = await workspaceWrite(() =>
        createWorkspace(app, workspaceWriteInput(input)),
      );
      return { workspace: workspaceView(workspace) };
    },
  });
}
