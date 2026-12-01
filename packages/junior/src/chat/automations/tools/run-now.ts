import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { runAutomationNow } from "@/chat/automations/edit";
import {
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
import { storedAutomationDeliveryTarget } from "@/chat/automations/tool-destination";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export const runAutomationNowToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AUTOMATIONS_TOOL_SOURCE,
  approvalMode: "review",
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  executionMode: "sequential",
  description:
    "Queue an existing active scheduled automation to run as soon as possible, without changing its schedule. Use when the user asks to run it now. Anyone who can manage the automation can run it. When it uses its creator's credentials, only the creator can run it now. Event automations run only when a matching event arrives, so they cannot run now.",
  inputSchema: z
    .object({
      automation_id: z
        .string()
        .min(1)
        .describe(
          "ID of the active scheduled automation to run now, from searchAutomations or its dashboard URL.",
        ),
    })
    .strict(),
  outputSchema: automationToolResultSchema.omit({ objectCards: true }),
});

/** Create the tool that marks an active scheduled Automation due now. */
export function createRunAutomationNowTool(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  context: AutomationToolContext,
  catalog: EventCatalog,
) {
  return zodTool({
    ...runAutomationNowToolDefinition,
    // A run delivers where the stored Automation says. One that the caller
    // cannot reach gets no facts, and the call itself fails.
    guardian: async ({ automation_id: automationId }) => {
      const current = await requireToolCaller(context)
        .then((caller) => requireToolAutomation(app, caller, automationId))
        .catch((error: unknown) => {
          if (error instanceof ToolInputError) return undefined;
          throw error;
        });
      return current?.kind === "scheduled"
        ? { target: await storedAutomationDeliveryTarget(app, current.task) }
        : undefined;
    },
    async execute({ automation_id: automationId }) {
      const current = await requireToolAutomation(
        app,
        await requireToolCaller(context),
        automationId,
      );
      const next = await runAutomationNow(app, current);
      return {
        automation: compactAutomation(app, next, catalog),
      };
    },
  });
}
