import { updateViewerAutomation } from "@/automations/edit";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { automationEditSchema, automationUpdateSchema } from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Save a partial edit of one Automation. */
export const updateAutomationOperation = defineOperation({
  name: "updateAutomation",
  description:
    "Change the title, task, schedule or event trigger, outcomes, or credential use of an automation that you can manage. Fields that you leave out keep their values. It returns the saved settings and their new revision. It does not start a run.",
  input: automationUpdateSchema.safeExtend(automationIdInput),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, { id, ...update }, { app }) =>
    mapAutomationErrors(() => updateViewerAutomation(app, viewer, id, update)),
  api: { method: "PATCH", path: "/api/automations/:id" },
  mcp: { title: "Update automation", scope: "automations:manage" },
});
