import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  cancelConversationPendingMessagesBodySchema,
  cancelConversationPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { cancelConversationPendingMessagesForViewer } from "../cancel-pending-messages";
import { conversationIdInput } from "./inputs";

/** Drop the messages that wait for the running Turn. The Turn continues. */
export const cancelQueuedMessagesOperation = defineOperation({
  name: "cancelQueuedMessages",
  description:
    "Drop the messages that wait for the running turn of one of your conversations. Without a filter, it drops every one. The running turn continues.",
  input:
    cancelConversationPendingMessagesBodySchema.extend(conversationIdInput),
  output: cancelConversationPendingMessagesResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    cancelConversationPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/pending-messages",
  },
  mcp: { title: "Cancel queued messages", scope: "conversations:manage" },
});
