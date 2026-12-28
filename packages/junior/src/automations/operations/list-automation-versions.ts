import * as z from "zod";
import { readViewerAutomationVersions } from "@/automations/read";
import { automationResultFields } from "@/automations/result";
import { automationTaskSchema } from "@/db/automation-task";
import type { Viewer } from "@/operations/viewer";
import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  automationVersionListSchema,
  eventTriggerDescriptionSchema,
} from "../schema";
import {
  agentAutomationInput,
  agentAutomationRead,
  automationIdInput,
} from "./agent-tool";
import { mapAutomationErrors } from "./errors";

const agentVersionSchema = z
  .object({
    version: z.number().int().positive(),
    created_at: z.string(),
    edited_by: z
      .object({ name: z.string().nullable(), username: z.string().nullable() })
      .nullable()
      .describe("Who saved this version. Null when nobody is recorded."),
    current: z
      .boolean()
      .describe("True for the newest version that matches the settings now"),
    title: z.string().nullable(),
    task: automationTaskSchema,
    schedule: z.string().optional().describe("Schedule of a scheduled version"),
    timezone: z.string().optional(),
    trigger: eventTriggerDescriptionSchema
      .optional()
      .describe("Trigger of an event version"),
    credential_mode: z.enum(["system", "creator"]),
    model: z
      .string()
      .optional()
      .describe("Model of the version. Absent when it used the default model."),
    outcomes: z.array(
      z.object({
        action: z.string(),
        destination: z.object({
          channel: z.string(),
          thread: z.string().nullable(),
        }),
      }),
    ),
  })
  .strict();

export const listAutomationVersionsOperation = defineOperation({
  name: "listAutomationVersions",
  description:
    "List the saved versions of an automation, newest first, with the version that matches its current settings.",
  input: z.object(automationIdInput).strict(),
  output: automationVersionListSchema,
  annotations: readAnnotations,
  run: (viewer: Viewer, { id }, { app }) =>
    mapAutomationErrors(() => readViewerAutomationVersions(app, viewer, id)),
  api: { method: "GET", path: "/api/automations/:id/versions" },
  mcp: { title: "List automation versions", scope: "automations:read" },
  agent: {
    ...agentAutomationRead,
    description:
      "Return the saved versions of one scheduled or event automation, newest first, with what each version ran and which one matches its settings now. Each edit that changes the settings saves a version.",
    input: agentAutomationInput(
      "ID of the automation, from searchAutomations or its dashboard URL.",
    ),
    output: {
      schema: z
        .object({
          versions: z.array(agentVersionSchema),
          truncated: z.boolean(),
        })
        .strict(),
      toOutput: (listed) => ({
        versions: listed.versions.map((saved) => {
          const { definition } = saved;
          const { credential_mode, outcomes } = automationResultFields(
            { ...definition, createdBy: {} },
            false,
          );
          return {
            version: saved.version,
            created_at: saved.createdAt,
            edited_by: saved.editedBy
              ? {
                  name: saved.editedBy.fullName ?? null,
                  username: saved.editedBy.userName ?? null,
                }
              : null,
            current: saved.version === listed.activeVersion,
            title: definition.title,
            task: definition.task,
            ...(saved.kind === "scheduled"
              ? {
                  schedule: saved.definition.schedule.description,
                  timezone: saved.definition.schedule.timezone,
                }
              : { trigger: saved.trigger }),
            credential_mode,
            model: definition.modelId,
            outcomes,
          };
        }),
        truncated: listed.truncated,
      }),
    },
  },
});
