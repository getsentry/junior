import * as z from "zod";
import { automationToolViewer } from "@/automations/tool-access";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";

export const automationIdInput = {
  id: z.string().min(1).describe("Automation id, from searchAutomations."),
};

export function agentAutomationInput(description: string) {
  return {
    schema: z
      .object({ automation_id: z.string().min(1).describe(description) })
      .strict(),
    toInput: ({ automation_id }: { automation_id: string }) => ({
      id: automation_id,
    }),
  };
}

export const agentAutomationRead = {
  exposure: "deferred" as const,
  source: AUTOMATIONS_TOOL_SOURCE,
  viewer: automationToolViewer,
};

export const agentAutomationWrite = {
  ...agentAutomationRead,
  approvalMode: "review" as const,
};
