import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  steerConversationPendingMessagesBodySchema,
  steerConversationPendingMessagesResponseSchema,
} from "../schema/pending-messages";
import { steerConversationPendingMessagesForViewer } from "../steer-pending-messages";
import { conversationIdInput } from "./inputs";

/** Send waiting Messages into the running Turn now. */
export const steerQueuedMessagesOperation = defineOperation({
  name: "steerQueuedMessages",
  description:
    "Send messages that wait for the running turn of one of your conversations into that turn now.",
  input: steerConversationPendingMessagesBodySchema.extend(conversationIdInput),
  output: steerConversationPendingMessagesResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    steerConversationPendingMessagesForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/pending-messages/steer",
  },
});
