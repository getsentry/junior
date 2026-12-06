import * as z from "zod";
import { readViewerAutomationExecutions } from "@/automations/read";
import { defineOperation, readAnnotations } from "@/api/operation";
import { automationExecutionListSchema } from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Read the newest finished executions of one Automation. */
export const listAutomationExecutionsOperation = defineOperation({
  name: "listAutomationExecutions",
  description:
    "Read the newest finished executions of one automation that you can see, by day.",
  input: z.object(automationIdInput),
  output: automationExecutionListSchema,
  annotations: readAnnotations,
  run: (viewer, { id }, services) =>
    mapAutomationErrors(() =>
      readViewerAutomationExecutions(services.app, viewer, id),
    ),
  api: { method: "GET", path: "/api/automations/:id/executions" },
});
