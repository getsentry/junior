import { defineOperation } from "@/operations/operation";
import { throwWorkspaceInputError, workspaceReport } from "../report";
import { workspaceBodySchema, workspaceSchema } from "../schema/workspace";
import { createWorkspace } from "@/chat/sandbox/workspaces/store";

export const createWorkspaceOperation = defineOperation({
  name: "createWorkspace",
  description: "Create a workspace recipe.",
  input: workspaceBodySchema,
  output: workspaceSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (_viewer, input, { app }) => {
    try {
      return workspaceReport(await createWorkspace(app, input));
    } catch (error) {
      throwWorkspaceInputError(error);
    }
  },
  api: { method: "POST", path: "/api/workspaces", status: 201 },
});
