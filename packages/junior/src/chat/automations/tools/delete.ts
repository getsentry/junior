import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { removedCardSchema } from "@/chat/conversations/cards";
import {
  deleteToolAutomation,
  requireToolAutomation,
  requireToolCaller,
  type AutomationToolContext,
} from "@/chat/automations/tool-access";
import {
  automationToolResultSchema,
  compactAutomation,
} from "@/chat/automations/tool-support";
import type { EventCatalog } from "@/chat/events/catalog";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";

export const deleteAutomationToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AUTOMATIONS_TOOL_SOURCE,
  approvalMode: "review",
  annotations: {
    destructiveHint: true,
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
    "Delete one scheduled or event automation. Anyone in the workspace can delete an automation in a public channel. Automations in private channels and DMs can be deleted from there or by their creator.",
  inputSchema: z
    .object({
      automation_id: z
        .string()
        .min(1)
        .describe(
          "ID of the automation to delete, from searchAutomations or its dashboard URL.",
        ),
    })
    .strict(),
  outputSchema: automationToolResultSchema
    .omit({ objectCards: true })
    .extend({ removedCards: z.array(removedCardSchema) }),
});

/** Create the tool that deletes one Automation. */
export function createDeleteAutomationTool(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  context: AutomationToolContext,
  catalog: EventCatalog,
) {
  return zodTool({
    ...deleteAutomationToolDefinition,
    async execute({ automation_id: automationId }) {
      const current = await requireToolAutomation(
        app,
        await requireToolCaller(context),
        automationId,
      );
      const deleted = await deleteToolAutomation(app, current);
      // Linked work keeps the Automation. The reply shows no card for it,
      // because no card shows that the Automation is deleted.
      return {
        automation: compactAutomation(app, deleted, catalog),
        removedCards: [{ plugin: "junior", key: automationId }],
      };
    },
  });
}
