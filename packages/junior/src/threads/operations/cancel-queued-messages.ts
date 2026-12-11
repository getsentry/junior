import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  cancelThreadPendingMessagesBodySchema,
  cancelThreadPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { cancelThreadPendingMessagesForViewer } from "../cancel-pending-messages";
import { threadIdInput } from "./inputs";

/** Drop the messages that wait for the running Turn. The Turn continues. */
export const cancelQueuedMessagesOperation = defineOperation({
  name: "cancelQueuedMessages",
  description:
    "Drop the messages that wait for the running turn of one of your conversations. Without a filter, it drops every one. The running turn continues.",
  input: cancelThreadPendingMessagesBodySchema.extend(threadIdInput),
  output: cancelThreadPendingMessagesResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    cancelThreadPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/queued-messages",
  },
  mcp: { title: "Cancel queued messages", scope: "conversations:manage" },
});
