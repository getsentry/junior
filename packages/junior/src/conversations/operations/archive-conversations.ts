import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  archiveConversationsBodySchema,
  archiveConversationsResponseSchema,
} from "../schema/archive";
import { archiveConversations } from "../archive";

/** Archive or restore Conversations, or archive every done one. */
export const archiveConversationsOperation = defineOperation({
  name: "archiveConversations",
  description:
    'Archive or restore conversations for everyone in them. Pass `conversations` to change the ones you list, or `filter: "done"` to archive all of your done conversations once. Archiving a conversation hides it and its child conversations and stops their running work. A restore fails while a conversation above it is archived. A new message from a person restores the conversation and the archived conversations above it.',
  input: archiveConversationsBodySchema,
  output: archiveConversationsResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, body, services) =>
    archiveConversations(services.app, viewer, body, services),
  api: { method: "POST", path: "/api/conversations/archive" },
  mcp: { title: "Archive conversations", scope: "conversations:manage" },
});
