import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { eventTriggerDescriptionSchema } from "@/api/schema/automation";
import { readViewerAutomationVersions } from "@/chat/automations/read";
import { automationResultFields } from "@/chat/automations/result";
import { automationTaskSchema } from "@/chat/automations/task";
import {
  requireToolAutomation,
  requireToolCaller,
  type AutomationToolContext,
} from "@/chat/automations/tool-access";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

const versionResultSchema = z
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

export const listAutomationVersionsToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AUTOMATIONS_TOOL_SOURCE,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  description:
    "Return the saved versions of one scheduled or event automation, newest first, with what each version ran and which one matches its settings now. Each edit that changes the settings saves a version.",
  inputSchema: z
    .object({
      automation_id: z
        .string()
        .min(1)
        .describe(
          "ID of the automation, from searchAutomations or its dashboard URL.",
        ),
    })
    .strict(),
  outputSchema: z
    .object({ versions: z.array(versionResultSchema), truncated: z.boolean() })
    .strict(),
});

/** Create the read-only tool that lists the saved versions of an Automation. */
export function createListAutomationVersionsTool(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  context: AutomationToolContext,
) {
  return zodTool({
    ...listAutomationVersionsToolDefinition,
    async execute({ automation_id: automationId }) {
      const caller = await requireToolCaller(context);
      // A repairable error for an Automation that the caller cannot manage.
      await requireToolAutomation(app, caller, automationId);
      const listed = await readViewerAutomationVersions(
        app,
        caller.viewer,
        automationId,
      );
      return {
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
            outcomes,
          };
        }),
        truncated: listed.truncated,
      };
    },
  });
}
