/** Own the agent tool fields that the Automation operations share. */
import * as z from "zod";
import { automationToolViewer } from "@/automations/tool-access";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";

// The route param, which MCP takes as an input field.
export const automationIdInput = {
  id: z.string().min(1).describe("Automation id, from searchAutomations."),
};

// The agent tools name the Automation `automation_id`.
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

// Every agent Automation tool is deferred and acts as the Turn's caller.
export const agentAutomationRead = {
  exposure: "deferred" as const,
  source: AUTOMATIONS_TOOL_SOURCE,
  viewer: automationToolViewer,
};

// The agent tools that change an Automation go through Guardian one at a time.
export const agentAutomationWrite = {
  ...agentAutomationRead,
  approvalMode: "review" as const,
  executionMode: "sequential" as const,
};
