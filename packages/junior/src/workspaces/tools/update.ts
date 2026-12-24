import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { updateWorkspace } from "@/chat/sandbox/workspaces/store";
import {
  describeWorkspaceWrite,
  prepareWorkspaceWriteArguments,
  workspaceSchema,
  workspaceView,
  workspaceWrite,
  workspaceWriteInput,
  workspaceWriteSchemas,
  WORKSPACES_TOOL_SOURCE,
  type WorkspaceWriteInput,
} from "../tool-support";

export function updateWorkspaceToolDefinition(
  providers: [string, ...string[]],
) {
  const { providerNames, workspaceInputSchema } =
    workspaceWriteSchemas(providers);
  return zodToolDefinition({
    exposure: "deferred",
    source: WORKSPACES_TOOL_SOURCE,
    approvalMode: "review",
    describeProposal: ({ id: _id, ...input }) =>
      describeWorkspaceWrite("Replace", input),
    guardian: ({ id }) => ({
      target: { ref: `Workspace ${id}`, audience: "internal" },
    }),
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: `Replace an install-wide Workspace recipe. Repository providers: ${providerNames}. Use the Workspace ID returned by listWorkspaces.`,
    inputSchema: workspaceInputSchema
      .extend({
        id: z.string().uuid().describe("Workspace ID from listWorkspaces."),
      })
      .strict(),
    prepareArguments(args) {
      const input = args as WorkspaceWriteInput & { id: string };
      return {
        ...prepareWorkspaceWriteArguments(input),
        id: input.id,
      };
    },
    outputSchema: juniorToolOutputSchema.extend({
      workspace: workspaceSchema,
    }),
  });
}

export function createUpdateWorkspaceTool(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  providers: [string, ...string[]],
) {
  return zodTool({
    ...updateWorkspaceToolDefinition(providers),
    async execute({ id, ...input }) {
      const workspace = await workspaceWrite(() =>
        updateWorkspace(app, id, workspaceWriteInput(input)),
      );
      if (!workspace) {
        throw new ToolInputError(
          `Workspace not found: ${id}. Use listWorkspaces to find its ID.`,
        );
      }
      return { workspace: workspaceView(workspace) };
    },
  });
}
