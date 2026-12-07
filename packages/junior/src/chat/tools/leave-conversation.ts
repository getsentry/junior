import * as z from "zod";
import { leaveConversationAs } from "@/conversations/participation";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  JOIN_LEAVE_TOOL_SOURCE,
  joinLeaveOutputSchema,
  requireActorUser,
  toJoinLeaveToolResult,
} from "@/chat/tool-support/join-leave";

export const leaveConversationToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: JOIN_LEAVE_TOOL_SOURCE,
  executionMode: "sequential",
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Leave this conversation for the current user. It leaves their feed and clears their pin. In a private conversation they also lose access, and only another participant can invite them back. When nobody else is still in it, it archives the conversation for everyone. Their next mention here joins them again.",
  inputSchema: z.object({}).strict(),
  outputSchema: joinLeaveOutputSchema,
});

/**
 * Build the tool that lets the person who started the Turn leave the current
 * Conversation, as `createJoinConversationTool` joins it.
 */
export function createLeaveConversationTool(context: ToolRuntimeContext) {
  return zodTool({
    ...leaveConversationToolDefinition,
    execute: async () =>
      toJoinLeaveToolResult(
        await leaveConversationAs(
          context.app,
          await requireActorUser(context),
          context.conversationId,
        ),
      ),
  });
}
