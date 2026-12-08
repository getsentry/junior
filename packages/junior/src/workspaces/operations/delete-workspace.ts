import { defineOperation } from "@/api/operation";
import { throwApiError } from "@/api/http";
import {
  deleteWorkspaceResponseSchema,
  workspaceParamsSchema,
} from "../schema/workspace";
import { deleteWorkspace } from "../store";

/** Delete one Workspace recipe. */
export const deleteWorkspaceOperation = defineOperation({
  name: "deleteWorkspace",
  description: "Delete one workspace recipe.",
  input: workspaceParamsSchema,
  output: deleteWorkspaceResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (_viewer, { id }, { app }) => {
    if (!(await deleteWorkspace(app, id))) {
      throwApiError(404, "Workspace not found.");
    }
    return { deleted: true as const };
  },
  api: { method: "DELETE", path: "/api/workspaces/:id" },
});
