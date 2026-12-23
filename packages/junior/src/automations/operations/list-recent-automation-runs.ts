import * as z from "zod";
import { readViewerAutomationRuns } from "@/automations/read";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { automationRunListSchema } from "../schema";

export const listRecentAutomationRunsOperation = defineOperation({
  name: "listRecentAutomationRuns",
  description:
    "List the newest runs of the automations that you can see and of the deleted automations that you owned.",
  input: z.object({}),
  output: automationRunListSchema,
  annotations: readAnnotations,
  run: (viewer, _input, services) =>
    readViewerAutomationRuns(services.app, viewer),
  api: { method: "GET", path: "/api/automations/runs" },
});
