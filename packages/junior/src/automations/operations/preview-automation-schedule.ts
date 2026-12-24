import * as z from "zod";
import { previewAutomationSchedule } from "@/automations/editor";
import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  automationScheduleIntentSchema,
  automationSchedulePreviewSchema,
} from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

export const previewAutomationScheduleOperation = defineOperation({
  name: "previewAutomationSchedule",
  description:
    "Preview a schedule for one automation that you can see, with its next run, without saving it.",
  input: z
    .object({ ...automationIdInput, schedule: automationScheduleIntentSchema })
    .strict(),
  output: automationSchedulePreviewSchema,
  annotations: readAnnotations,
  run: (viewer, { id, schedule }, services) =>
    mapAutomationErrors(() =>
      previewAutomationSchedule(services.app, viewer, id, schedule),
    ),
  api: { method: "POST", path: "/api/automations/:id/preview" },
});
