import * as z from "zod";
import { activateViewerAutomationVersion } from "@/automations/edit";
import { automationRevision } from "@/automations/revision";
import { requireToolAutomation } from "@/automations/tool-access";
import {
  automationToolResult,
  automationToolResultSchema,
} from "@/automations/tool-support";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import type { Viewer } from "@/api/viewer";
import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  automationEditSchema,
  automationVersionActivateSchema,
} from "../schema";
import { agentAutomationWrite, automationIdInput } from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Make a saved version the current settings again. */
export const activateAutomationVersionOperation = defineOperation({
  name: "activateAutomationVersion",
  description:
    "Make a saved version of an automation its current settings again. This saves a new version, so history stays. A version that delivers to another destination cannot be restored.",
  input: automationVersionActivateSchema.extend({
    ...automationIdInput,
    version: z.coerce
      .number()
      .int()
      .positive()
      .describe("Version number, from listAutomationVersions."),
  }),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer: Viewer, { id, ...input }, { app }) =>
    mapAutomationErrors(() =>
      activateViewerAutomationVersion(app, viewer, id, input),
    ),
  api: {
    method: "POST",
    path: "/api/automations/:id/versions/:version/activate",
  },
  mcp: { title: "Restore automation version", scope: "automations:manage" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Restore a saved version of a scheduled or event automation, so its settings match that version again. This saves a new version, so the history stays. A version that delivers to another destination, or a one-time schedule, cannot be restored. A non-creator who restores a version switches it to system credentials.",
    input: {
      schema: z
        .object({
          automation_id: z
            .string()
            .min(1)
            .describe(
              "ID of the automation, from searchAutomations or its dashboard URL.",
            ),
          version: z
            .number()
            .int()
            .positive()
            .describe(
              "Version number to restore, from listAutomationVersions.",
            ),
        })
        .strict(),
      // The agent restores over whatever version is current now.
      toInput: async ({ automation_id, version }, { app }, viewer) => {
        const current = await requireToolAutomation(
          app,
          { viewer },
          automation_id,
        );
        return {
          id: automation_id,
          version,
          revision: automationRevision(current.task),
        };
      },
    },
    output: {
      schema: automationToolResultSchema,
      // The reply shows the changed Automation as a card.
      toOutput: async ({ id }, { app, conversationId }, viewer) =>
        automationToolResult(
          app,
          conversationId,
          await requireToolAutomation(app, { viewer }, id),
          buildEventCatalog(app),
          "changed",
        ),
    },
    // Only people in this organization see an Automation.
    guardian: ({ automation_id }) => ({
      target: { ref: `Automation ${automation_id}`, audience: "internal" },
    }),
  },
});
