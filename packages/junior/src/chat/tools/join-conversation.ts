import * as z from "zod";
import { joinConversationAs } from "@/conversations/participation";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  JOIN_LEAVE_TOOL_SOURCE,
  joinLeaveOutputSchema,
  requireActorUser,
  toJoinLeaveToolResult,
} from "@/chat/tool-support/join-leave";

export const joinConversationToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: JOIN_LEAVE_TOOL_SOURCE,
  executionMode: "sequential",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Join this conversation for the current user. It puts the conversation back in their feed. Only an invite adds them back to a private conversation that they left.",
  inputSchema: z.object({}).strict(),
  outputSchema: joinLeaveOutputSchema,
});

/**
 * Build the tool that lets the person who started the Turn join the current
 * Conversation. The registry never offers it to a Turn on a parent message,
 * because an agent wrote its input.
 */
export function createJoinConversationTool(context: ToolRuntimeContext) {
  return zodTool({
    ...joinConversationToolDefinition,
    execute: async () =>
      toJoinLeaveToolResult(
        await joinConversationAs(
          context.app,
          await requireActorUser(context),
          context.conversationId,
        ),
      ),
  });
}
