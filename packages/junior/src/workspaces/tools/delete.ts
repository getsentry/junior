import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { deleteWorkspace } from "@/chat/sandbox/workspaces/store";
import { workspaceWrite, WORKSPACES_TOOL_SOURCE } from "../tool-support";

export const deleteWorkspaceToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: WORKSPACES_TOOL_SOURCE,
  approvalMode: "review",
  describeProposal: ({ id }) => `Delete Workspace ${id}.`,
  guardian: ({ id }) => ({
    target: { ref: `Workspace ${id}`, audience: "internal" },
  }),
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Delete one install-wide Workspace recipe. Use the Workspace ID returned by listWorkspaces.",
  inputSchema: z
    .object({
      id: z.string().uuid().describe("Workspace ID from listWorkspaces."),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    deleted: z.literal(true),
  }),
});

export function createDeleteWorkspaceTool(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
) {
  return zodTool({
    ...deleteWorkspaceToolDefinition,
    async execute({ id }) {
      const deleted = await workspaceWrite(() => deleteWorkspace(app, id));
      if (!deleted) {
        throw new ToolInputError(
          `Workspace not found: ${id}. Use listWorkspaces to find its ID.`,
        );
      }
      return { deleted: true as const };
    },
  });
}
