import { defineOperation, writeAnnotations } from "@/api/operation";
import { throwApiError } from "@/api/http";
import { throwWorkspaceInputError, workspaceReport } from "../report";
import {
  workspaceBodySchema,
  workspaceIdFields,
  workspaceSchema,
} from "../schema/workspace";
import { updateWorkspace } from "../store";

/** Replace one Workspace recipe. */
export const updateWorkspaceOperation = defineOperation({
  name: "updateWorkspace",
  description: "Replace one workspace recipe.",
  input: workspaceBodySchema.safeExtend(workspaceIdFields),
  output: workspaceSchema,
  annotations: writeAnnotations,
  run: async (_viewer, { id, ...input }, { app }) => {
    try {
      const workspace = await updateWorkspace(app, id, input);
      if (!workspace) throwApiError(404, "Workspace not found.");
      return workspaceReport(workspace);
    } catch (error) {
      throwWorkspaceInputError(error);
    }
  },
  api: { method: "PUT", path: "/api/workspaces/:id" },
});
