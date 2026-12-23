import * as z from "zod";
import { readViewerAutomationSummary } from "@/automations/read";
import { throwApiError } from "@/operations/http";
import { attachAutomationMentions } from "../mentions";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { automationSummarySchema } from "../schema";
import { automationIdInput } from "./agent-tool";

export const getAutomationOperation = defineOperation({
  name: "getAutomation",
  description: "Read one automation that you can see.",
  input: z.object(automationIdInput),
  output: automationSummarySchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, services) => {
    const automation = await readViewerAutomationSummary(
      services.app,
      viewer,
      id,
    );
    if (!automation) throwApiError(404, "Automation was not found.");
    const [withMentions] = await attachAutomationMentions(
      services.app,
      services.app.sql,
      [automation],
    );
    return withMentions!;
  },
  api: { method: "GET", path: "/api/automations/:id" },
});
