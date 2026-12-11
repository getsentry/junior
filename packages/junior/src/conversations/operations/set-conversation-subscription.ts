import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  conversationSubscriptionBodySchema,
  conversationSubscriptionResponseSchema,
} from "../schema/subscription";
import { setConversationSubscription } from "../subscription";
import { conversationIdInput } from "./inputs";

/** Subscribe or unsubscribe the viewer. It never changes another person. */
export const setConversationSubscriptionOperation = defineOperation({
  name: "setConversationSubscription",
  description:
    "Subscribe to one of your conversations, or unsubscribe from it. Unsubscribe removes it only from your feed and clears your pin. When nobody else is subscribed, it archives the conversation for everyone. Your next mention of the bot in it subscribes you again.",
  input: conversationSubscriptionBodySchema.extend(conversationIdInput),
  output: conversationSubscriptionResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSubscription(services.app, viewer, conversationId, body),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/subscription",
  },
  mcp: {
    title: "Set conversation subscription",
    scope: "conversations:manage",
  },
});
