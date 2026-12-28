import { defineOperation, writeAnnotations } from "@/operations/operation";
import {
  cancelThreadPendingMessagesBodySchema,
  cancelThreadPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { cancelThreadPendingMessagesForViewer } from "@/threads/actions/cancel-pending-messages";
import { threadIdInput } from "./inputs";

export const cancelQueuedMessagesOperation = defineOperation({
  name: "cancelQueuedMessages",
  description:
    "Drop the messages that wait for the running turn of one of your conversations. Without a filter, it drops every one. The running turn continues.",
  input: cancelThreadPendingMessagesBodySchema.extend(threadIdInput),
  output: cancelThreadPendingMessagesResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { threadId, ...body }, services) =>
    cancelThreadPendingMessagesForViewer(services.app, viewer, threadId, body),
  api: {
    method: "DELETE",
    path: "/api/threads/:threadId/queued-messages",
  },
  mcp: { title: "Cancel queued messages", scope: "conversations:manage" },
});
