import type { BaseContext } from "@/base-context";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { listWorkspaces } from "@/chat/sandbox/workspaces/store";
import { workspaceSchema, workspaceView } from "../tool-support";

export const listWorkspacesToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  description:
    "List named repository workspaces that can replace the current sandbox.",
  inputSchema: z.object({}).strict(),
  outputSchema: juniorToolOutputSchema.extend({
    active_workspace_id: z.string().nullable(),
    workspaces: z.array(workspaceSchema),
  }),
});

export function createListWorkspacesTool(
  app: Pick<BaseContext, "sql">,
  workspaces: NonNullable<ToolRuntimeContext["workspaces"]>,
) {
  return zodTool({
    ...listWorkspacesToolDefinition,
    async execute() {
      return {
        active_workspace_id: workspaces.activeWorkspaceId() ?? null,
        workspaces: (await listWorkspaces(app.sql.db())).map(workspaceView),
      };
    },
  });
}
