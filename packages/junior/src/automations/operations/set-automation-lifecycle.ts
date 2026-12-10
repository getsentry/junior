import { changeViewerAutomationLifecycle } from "@/automations/edit";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { automationEditSchema, automationLifecycleSchema } from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Pause or resume one Automation. */
export const setAutomationLifecycleOperation = defineOperation({
  name: "setAutomationLifecycle",
  description:
    "Pause an automation so that it stops running, or resume a paused or blocked one. Only the creator can resume an automation that uses their credentials. Resuming does not start a run.",
  input: automationLifecycleSchema.extend(automationIdInput),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, { id, ...input }, { app }) =>
    mapAutomationErrors(() =>
      changeViewerAutomationLifecycle(app, viewer, id, input),
    ),
  api: { method: "POST", path: "/api/automations/:id/lifecycle" },
  mcp: { title: "Pause or resume automation", scope: "automations:manage" },
});
