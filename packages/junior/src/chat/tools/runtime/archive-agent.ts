import * as z from "zod";
import { setThreadArchive } from "@/threads/archive";
import type { AppContext } from "@/app/context-types";
import { stopChildAgent } from "@/chat/child-agents/stop";
import { AGENTS_TOOL_SOURCE } from "@/chat/child-agents/tool-source";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const archiveAgentOutputSchema = juniorToolOutputSchema.extend({
  conversation_id: z.string().min(1).describe("Archived child conversation ID"),
  archived_at: z.string().describe("When the child agent was archived"),
});

export const archiveAgentToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: AGENTS_TOOL_SOURCE,
  description:
    "Archive a child agent that this conversation started, a Thread or a Task, for everyone, when its work is done. It stops the child agent and every child agent it started, and they send no result. A person's new message restores it.",
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      conversation_id: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Child conversation ID from startAgent or listAgents to archive",
        ),
      apply_to_children: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "True also archives the child agents that it started, at any depth. Without it, the archive fails while any of them is not archived.",
        ),
    })
    .strict(),
  outputSchema: archiveAgentOutputSchema,
});

/** Create the tool that archives one child agent of one conversation. */
export function createArchiveAgentTool(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
) {
  return zodTool({
    ...archiveAgentToolDefinition,
    execute: async (input) => {
      const childConversationId = input.conversation_id;
      const child = await app.stores.conversations.get({
        conversationId: childConversationId,
      });
      if (!child || child.parentConversationId !== conversationId) {
        throw new ToolInputError(
          `${childConversationId} is not a child agent of this conversation. Use listAgents to find its conversation_id.`,
        );
      }
      const result = await setThreadArchive(app, {
        applyToChildren: input.apply_to_children ?? false,
        archived: true,
        conversationId: childConversationId,
        // New activity after this read, such as a person's message, refuses
        // the archive. An archived child keeps its time.
        lastSeenAt: new Date(child.lastActivityAtMs).toISOString(),
      });
      switch (result.status) {
        case "archived":
          // Archived work is done, so nothing in the archived tree runs. A
          // retry after a failed stop stops what still runs. A person's
          // message sent after the archive keeps running.
          await stopChildAgent(app, {
            childConversationId,
            parentConversationId: conversationId,
            sentAtMs: Date.parse(result.archivedAt),
          });
          return {
            conversation_id: childConversationId,
            archived_at: result.archivedAt,
          };
        case "conflict":
          throw new ToolInputError(
            `${childConversationId} received new activity. Check it again with listAgents before you archive it.`,
          );
        case "unarchived_children":
          throw new ToolInputError(
            `${childConversationId} has ${result.unarchivedChildCount} child conversation(s) that are not archived. Pass apply_to_children to archive them too.`,
          );
        case "missing":
        case "archived_ancestor":
        case "restored":
          throw new Error(
            `Archive of child agent ${childConversationId} returned ${result.status}`,
          );
      }
    },
  });
}
