import * as z from "zod";
import { runViewerAutomationNow } from "@/automations/edit";
import {
  automationToolContext,
  requireToolAutomation,
  requireToolCaller,
} from "@/automations/tool-access";
import { storedAutomationDeliveryTarget } from "@/automations/tool-destination";
import type { Viewer } from "@/api/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { automationEditSchema } from "../schema";
import {
  agentAutomationInput,
  agentAutomationWrite,
  automationIdInput,
} from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Queue one scheduled Automation to run now. */
export const runAutomationNowOperation = defineOperation({
  name: "runAutomationNow",
  description:
    "Queue an active scheduled automation to run as soon as possible, without changing its schedule. Event automations run only when a matching event arrives.",
  input: z.object(automationIdInput).strict(),
  output: automationEditSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer: Viewer, { id }, { app }) =>
    mapAutomationErrors(() => runViewerAutomationNow(app, viewer, id)),
  api: { method: "POST", path: "/api/automations/:id/run" },
  mcp: { title: "Run automation now", scope: "automations:write" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Queue an existing active scheduled automation to run as soon as possible, without changing its schedule. Use when the user asks to run it now. Anyone who can manage the automation can run it. When it uses its creator's credentials, only the creator can run it now. Event automations run only when a matching event arrives, so they cannot run now.",
    input: agentAutomationInput(
      "ID of the active scheduled automation to run now, from searchAutomations or its dashboard URL.",
    ),
    output: {
      schema: z
        .object({
          automation: z
            .object({
              id: z.string(),
              title: z.string().nullable(),
              status: z.string(),
            })
            .strict(),
        })
        .strict(),
      toOutput: ({ id, title, status }) => ({
        automation: { id, title, status },
      }),
    },
    // A run delivers where the stored Automation says. One that the caller
    // cannot reach gets no facts, and the call itself fails.
    guardian: async ({ automation_id }, context) => {
      const current = await requireToolCaller(automationToolContext(context))
        .then((caller) =>
          requireToolAutomation(context.app, caller, automation_id),
        )
        .catch((error: unknown) => {
          if (error instanceof ToolInputError) return undefined;
          throw error;
        });
      return current?.kind === "scheduled"
        ? {
            target: await storedAutomationDeliveryTarget(
              context.app,
              current.task,
            ),
          }
        : undefined;
    },
  },
});
