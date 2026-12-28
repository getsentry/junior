import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import * as z from "zod";
import { setThreadArchive } from "@/threads/actions/archive";
import { stopChildAgent } from "@/threads/actions/stop-child-agents";
import { AGENTS_TOOL_SOURCE } from "@/chat/child-agents/tool-source";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const archiveAgentOutputSchema = juniorToolOutputSchema.extend({
  thread_id: z.string().min(1).describe("Archived child conversation ID"),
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
      thread_id: z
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

export function createArchiveAgentTool(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  threadId: string,
) {
  return zodTool({
    ...archiveAgentToolDefinition,
    execute: async (input) => {
      const childThreadId = input.thread_id;
      const child = await app.stores.threads.get({
        threadId: childThreadId,
      });
      if (!child || child.parentThreadId !== threadId) {
        throw new ToolInputError(
          `${childThreadId} is not a child agent of this conversation. Use listAgents to find its thread_id.`,
        );
      }
      const result = await setThreadArchive(app, {
        applyToChildren: input.apply_to_children ?? false,
        archived: true,
        threadId: childThreadId,
        lastSeenAt: new Date(child.lastActivityAtMs).toISOString(),
      });
      switch (result.status) {
        case "archived":
          await stopChildAgent(app, {
            childThreadId,
            parentThreadId: threadId,
            sentAtMs: Date.parse(result.archivedAt),
          });
          return {
            thread_id: childThreadId,
            archived_at: result.archivedAt,
          };
        case "conflict":
          throw new ToolInputError(
            `${childThreadId} received new activity. Check it again with listAgents before you archive it.`,
          );
        case "unarchived_children":
          throw new ToolInputError(
            `${childThreadId} has ${result.unarchivedChildCount} child conversation(s) that are not archived. Pass apply_to_children to archive them too.`,
          );
        case "missing":
        case "archived_ancestor":
        case "restored":
          throw new Error(
            `Archive of child agent ${childThreadId} returned ${result.status}`,
          );
      }
    },
  });
}
