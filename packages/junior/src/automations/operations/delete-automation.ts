import * as z from "zod";
import { deleteViewerTask } from "@/automations/edit";
import type { Viewer } from "@/api/viewer";
import { removedCardSchema } from "@/chat/conversations/cards";
import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  agentAutomationInput,
  agentAutomationWrite,
  automationIdInput,
} from "./agent-tool";
import { mapAutomationErrors } from "./errors";

/** Delete one Automation. */
export const deleteAutomationOperation = defineOperation({
  name: "deleteAutomation",
  description:
    "Delete an automation that you can manage. It stops running, and its runs stay in history.",
  input: z.object(automationIdInput).strict(),
  output: z.object({ id: z.string(), deleted: z.literal(true) }).strict(),
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer: Viewer, { id }, { app }) => {
    await mapAutomationErrors(() => deleteViewerTask(app, viewer, id));
    return { id, deleted: true as const };
  },
  api: { method: "DELETE", path: "/api/automations/:id" },
  mcp: { title: "Delete automation", scope: "automations:manage" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Delete one scheduled or event automation. Anyone in the workspace can delete an automation in a public channel. Automations in private channels and DMs can be deleted from there or by their creator.",
    input: agentAutomationInput(
      "ID of the automation to delete, from searchAutomations or its dashboard URL.",
    ),
    output: {
      schema: z
        .object({
          automation_id: z.string(),
          deleted: z.literal(true),
          removedCards: z.array(removedCardSchema),
        })
        .strict(),
      // Linked work keeps the Automation. The reply shows no card for it,
      // because no card shows that the Automation is deleted.
      toOutput: ({ id }) => ({
        automation_id: id,
        deleted: true as const,
        removedCards: [{ plugin: "junior", key: id }],
      }),
    },
    // Only people in this organization see an Automation.
    guardian: ({ automation_id }) => ({
      target: { ref: `Automation ${automation_id}`, audience: "internal" },
    }),
  },
});
