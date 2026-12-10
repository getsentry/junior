import { defineOperation, readAnnotations } from "@/api/operation";
import { throwApiError } from "@/api/http";
import { workspaceDetailReport } from "../report";
import { workspaceParamsSchema, workspaceSchema } from "../schema/workspace";
import { getWorkspace } from "../store";

/** Read one Workspace recipe with its current snapshot. */
export const getWorkspaceOperation = defineOperation({
  name: "getWorkspace",
  description: "Read one workspace recipe and its current sandbox snapshot.",
  input: workspaceParamsSchema,
  output: workspaceSchema,
  annotations: readAnnotations,
  run: async (_viewer, { id }, { app }) => {
    const workspace = await getWorkspace(app, app.sql.db(), id);
    if (!workspace) throwApiError(404, "Workspace not found.");
    return workspaceDetailReport(app, workspace);
  },
  api: { method: "GET", path: "/api/workspaces/:id" },
});
