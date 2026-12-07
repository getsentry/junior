import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  archiveConversationBodySchema,
  archiveConversationResponseSchema,
} from "../schema/archive";
import { archiveConversation } from "../archive";
import { conversationIdInput } from "./inputs";

/** Archive or restore one Conversation, and optionally its children. */
export const archiveConversationOperation = defineOperation({
  name: "archiveConversation",
  description:
    "Archive one of your conversations, or restore it, for everyone in it. Archiving a conversation hides it and its child conversations and stops their running work. A restore fails while a conversation above it is archived. A new message from a person restores the conversation and the archived conversations above it.",
  input: archiveConversationBodySchema.extend(conversationIdInput),
  output: archiveConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    archiveConversation(services.app, viewer, conversationId, body, services),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/archive" },
  mcp: { title: "Archive conversation", scope: "conversations:manage" },
});
