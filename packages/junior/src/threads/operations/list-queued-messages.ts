import { defineOperation, readAnnotations } from "@/api/operation";
import { threadPendingMessagesReportSchema } from "../schema/pending-messages";
import { requireThreadPendingMessages } from "../pending-messages";
import { threadIdOnly } from "./inputs";

/** List the Messages that wait for the running Turn of one Conversation. */
export const listQueuedMessagesOperation = defineOperation({
  name: "listQueuedMessages",
  description:
    "List the messages that wait for the running turn of a conversation that you can read.",
  input: threadIdOnly,
  output: threadPendingMessagesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireThreadPendingMessages(services.app, conversationId, {
      viewer,
    }),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/queued-messages",
  },
});
