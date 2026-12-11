import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { getSandboxResources } from "@/chat/sandbox/resources";
import { baselineSnapshotReport, workspaceReport } from "../report";
import { workspaceListSchema } from "../schema/workspace";
import { listWorkspaces } from "../store";

/** List the Workspace recipes and the baseline Sandbox snapshot. */
export const listWorkspacesOperation = defineOperation({
  name: "listWorkspaces",
  description:
    "List the workspace recipes, the baseline sandbox snapshot, and the default sandbox vCPUs.",
  input: z.object({}),
  output: workspaceListSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) => {
    const [baselineSnapshot, workspaces] = await Promise.all([
      baselineSnapshotReport(app),
      listWorkspaces(app.sql.db()),
    ]);
    return {
      baselineSnapshot,
      defaultVcpus: getSandboxResources(app)?.vcpus ?? null,
      workspaces: workspaces.map(workspaceReport),
    };
  },
  api: { method: "GET", path: "/api/workspaces" },
});
