import * as z from "zod";
import { updateConversationSubscription } from "@/api/conversations/subscription";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const CONVERSATION_SUBSCRIPTION_TOOL_SOURCE = {
  id: "conversation-subscription",
  description:
    "Subscribe or unsubscribe the current user from this conversation's feed.",
} as const;

export const setConversationSubscriptionToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: CONVERSATION_SUBSCRIPTION_TOOL_SOURCE,
  executionMode: "sequential",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Subscribe the current user to this conversation, or unsubscribe them. Unsubscribe removes it only from their feed and clears their pin. When nobody else is subscribed, it archives the conversation for everyone. Their next mention here subscribes them again.",
  inputSchema: z
    .object({
      subscribed: z.boolean().describe("False unsubscribes the current user."),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    archived_at: z
      .string()
      .nullable()
      .describe("Set when the conversation is archived for everyone."),
    subscribed: z.boolean(),
  }),
});

/**
 * Build the tool that changes the subscription of the person who started
 * the Turn, in the current Conversation. The actor comes from the runtime,
 * not from model arguments, so it cannot change another person's
 * subscription. The registry never offers it to a Turn on a parent message,
 * because an agent wrote its input. Contract:
 * `api/conversations/subscription.ts`.
 */
export function createSetConversationSubscriptionTool(
  context: ToolRuntimeContext,
) {
  return zodTool({
    ...setConversationSubscriptionToolDefinition,
    async execute(input) {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so their subscription cannot change. No change to the call can fix this.",
        );
      }
      const result = await updateConversationSubscription(
        context.app,
        user,
        context.conversationId,
        input.subscribed,
      );
      if (result === "not_participant") {
        throw new ToolInputError(
          "This person is not a participant of this conversation, so they have no subscription to change. No change to the call can fix this.",
        );
      }
      if (result === "not_root") {
        throw new ToolInputError(
          "This conversation is a child of another conversation and follows its root's subscription, so only the root can be joined or left. No change to the call can fix this.",
        );
      }
      return {
        archived_at: result.archivedAt,
        subscribed: result.subscribed,
      };
    },
  });
}
