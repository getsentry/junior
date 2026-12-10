import * as z from "zod";
import { readViewerAutomationEdit } from "@/automations/edit";
import { defineOperation, readAnnotations } from "@/api/operation";
import { automationEditSchema } from "../schema";
import { automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Read the exact editable values of one Automation. */
export const getAutomationEditOperation = defineOperation({
  name: "getAutomationEdit",
  description: "Read the editable values of one automation that you can see.",
  input: z.object(automationIdInput),
  output: automationEditSchema,
  annotations: readAnnotations,
  run: (viewer, { id }, services) =>
    mapAutomationErrors(() =>
      readViewerAutomationEdit(services.app, viewer, id),
    ),
  api: { method: "GET", path: "/api/automations/:id/edit" },
});
