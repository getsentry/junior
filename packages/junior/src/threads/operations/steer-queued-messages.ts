import { defineOperation, writeAnnotations } from "@/operations/operation";
import {
  steerThreadPendingMessagesBodySchema,
  steerThreadPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { steerThreadPendingMessagesForViewer } from "@/threads/actions/steer-pending-messages";
import { threadIdInput } from "./inputs";

export const steerQueuedMessagesOperation = defineOperation({
  name: "steerQueuedMessages",
  description:
    "Send messages that wait for the running turn of one of your conversations into that turn now.",
  input: steerThreadPendingMessagesBodySchema.extend(threadIdInput),
  output: steerThreadPendingMessagesResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId, ...body }, services) =>
    steerThreadPendingMessagesForViewer(services.app, viewer, threadId, body),
  api: {
    method: "POST",
    path: "/api/threads/:threadId/queued-messages/steer",
  },
});
