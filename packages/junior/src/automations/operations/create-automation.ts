import { createViewerAutomation } from "@/automations/edit";
import { automationCreateSchema } from "@/automations/create-schema";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { automationEditSchema } from "../schema";
import { mapAutomationErrors } from "./errors";

/** Create an Automation that delivers to a public Slack channel. */
export const createAutomationOperation = defineOperation({
  name: "createAutomation",
  description:
    "Create a scheduled or event automation that delivers to a public Slack channel, with you as its creator. Each run starts agent work. It returns the saved settings. Sending the same idempotencyKey again returns the same automation.",
  input: automationCreateSchema,
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, input, { app }) =>
    mapAutomationErrors(() => createViewerAutomation(app, viewer, input)),
  api: { method: "POST", path: "/api/automations" },
  mcp: { title: "Create automation", scope: "automations:write" },
});
