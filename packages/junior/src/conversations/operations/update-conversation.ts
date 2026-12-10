import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  updateConversationBodySchema,
  updateConversationResponseSchema,
} from "../schema/update";
import { updateConversation } from "../update";
import { conversationIdInput } from "./inputs";

/** Change the title, Space, or Slack Delivery of one Conversation. */
export const updateConversationOperation = defineOperation({
  name: "updateConversation",
  description:
    "Change one of your conversations for everyone in it: its title, its Space, whether it is a Space's root, or whether its Slack replies are paused. Set only the fields to change. The changes apply in the order title, Space, Slack replies. The first one that fails stops the request, and the ones before it stay. Returns the fields that changed.",
  input: updateConversationBodySchema.safeExtend(conversationIdInput),
  output: updateConversationResponseSchema,
  // spaceRoot false deletes a Space's instructions and configuration.
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    updateConversation(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/conversations/:conversationId" },
  mcp: { title: "Update conversation", scope: "conversations:manage" },
});
