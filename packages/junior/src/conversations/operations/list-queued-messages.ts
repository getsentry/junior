import { defineOperation, readAnnotations } from "@/api/operation";
import { conversationPendingMessagesReportSchema } from "../schema/pending-messages";
import { requireConversationPendingMessages } from "../pending-messages";
import { conversationIdOnly } from "./inputs";

/** List the Messages that wait for the running Turn of one Conversation. */
export const listQueuedMessagesOperation = defineOperation({
  name: "listQueuedMessages",
  description:
    "List the messages that wait for the running turn of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationPendingMessagesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationPendingMessages(services.app, conversationId, {
      viewer,
    }),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/pending-messages",
  },
});
