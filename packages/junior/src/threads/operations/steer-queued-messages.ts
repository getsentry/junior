import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  steerThreadPendingMessagesBodySchema,
  steerThreadPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { steerThreadPendingMessagesForViewer } from "../steer-pending-messages";
import { threadIdInput } from "./inputs";

/** Send waiting Messages into the running Turn now. */
export const steerQueuedMessagesOperation = defineOperation({
  name: "steerQueuedMessages",
  description:
    "Send messages that wait for the running turn of one of your conversations into that turn now.",
  input: steerThreadPendingMessagesBodySchema.extend(threadIdInput),
  output: steerThreadPendingMessagesResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    steerThreadPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/queued-messages/steer",
  },
});
