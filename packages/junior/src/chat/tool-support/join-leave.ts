import * as z from "zod";
import type { User } from "@sentry/junior-plugin-api";
import type { JoinLeaveRefusal } from "@/conversations/participation";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

/** The tool source that `joinConversation` and `leaveConversation` share. */
export const JOIN_LEAVE_TOOL_SOURCE = {
  id: "join-leave-conversation",
  description: "Join or leave this conversation for the current user.",
} as const;

/** The output of `joinConversation` and `leaveConversation`. */
export const joinLeaveOutputSchema = juniorToolOutputSchema.extend({
  archived_at: z
    .string()
    .nullable()
    .describe("Set when the conversation is archived for everyone."),
});

/**
 * The User of the person who started the Turn. The actor comes from the
 * runtime, not from model arguments, so a tool cannot change another person.
 */
export async function requireActorUser(
  context: ToolRuntimeContext,
): Promise<User> {
  const user = (await context.resolveActorIdentity?.())?.user;
  if (!user) {
    throw new ToolInputError(
      "This person has no linked User, so they cannot join or leave. No change to the call can fix this.",
    );
  }
  return user;
}

/** Map a Join or Leave result to the tool result, or a refusal to an error. */
export function toJoinLeaveToolResult(
  result: { archivedAt: string | null } | JoinLeaveRefusal,
) {
  if (result === "not_participant") {
    throw new ToolInputError(
      "This person is not a participant of this conversation. No change to the call can fix this.",
    );
  }
  if (result === "not_root") {
    throw new ToolInputError(
      "This conversation is a child of another conversation and follows its root, so only the root can be joined or left. No change to the call can fix this.",
    );
  }
  return { archived_at: result.archivedAt };
}
