import { defineOperation, readAnnotations } from "@/operations/operation";
import { threadPendingMessagesReportSchema } from "../schema/pending-messages";
import { requireThreadPendingMessages } from "@/threads/actions/pending-messages";
import { threadIdOnly } from "./inputs";

export const listQueuedMessagesOperation = defineOperation({
  name: "listQueuedMessages",
  description:
    "List the messages that wait for the running turn of a conversation that you can read.",
  input: threadIdOnly,
  output: threadPendingMessagesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId }, services) =>
    requireThreadPendingMessages(services.app, threadId, {
      viewer,
    }),
  api: {
    method: "GET",
    path: "/api/threads/:threadId/queued-messages",
  },
});
