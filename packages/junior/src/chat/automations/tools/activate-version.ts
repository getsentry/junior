import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { activateViewerAutomationVersion } from "@/chat/automations/edit";
import { automationRevision } from "@/chat/automations/revision";
import {
  requireToolAutomation,
  requireToolCaller,
  type AutomationToolContext,
} from "@/chat/automations/tool-access";
import {
  automationToolResult,
  automationToolResultSchema,
} from "@/chat/automations/tool-support";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";
import type { EventCatalog } from "@/chat/events/catalog";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

export const activateAutomationVersionToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AUTOMATIONS_TOOL_SOURCE,
  approvalMode: "review",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  // Only people in this organization see an Automation.
  guardian: ({ automation_id }) => ({
    target: { ref: `Automation ${automation_id}`, audience: "internal" },
  }),
  executionMode: "sequential",
  description:
    "Restore a saved version of a scheduled or event automation, so its settings match that version again. This saves a new version, so the history stays. A version that delivers to another destination, or a one-time schedule, cannot be restored. A non-creator who restores a version switches it to system credentials.",
  inputSchema: z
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
        .describe("Version number to restore, from listAutomationVersions."),
    })
    .strict(),
  outputSchema: automationToolResultSchema,
});

/** Create the tool that makes a saved Automation version its settings again. */
export function createActivateAutomationVersionTool(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "sql"
    | "state"
  >,
  context: AutomationToolContext,
  catalog: EventCatalog,
) {
  return zodTool({
    ...activateAutomationVersionToolDefinition,
    async execute({ automation_id: automationId, version }) {
      const caller = await requireToolCaller(context);
      const current = await requireToolAutomation(app, caller, automationId);
      await activateViewerAutomationVersion(app, caller.viewer, automationId, {
        version,
        revision: automationRevision(current.task),
      });
      return automationToolResult(
        app,
        context.conversationId,
        await requireToolAutomation(app, caller, automationId),
        catalog,
        "changed",
      );
    },
  });
}
