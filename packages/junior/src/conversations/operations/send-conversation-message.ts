import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  acceptedConversationMessageSchema,
  createConversationMessageBodySchema,
} from "../schema/create";
import { appendConversationMessageForViewer } from "../create";
import { conversationIdInput, MESSAGE_BODY_LIMIT } from "./inputs";

/** Send the viewer's Message to one Conversation. */
export const sendConversationMessageOperation = defineOperation({
  name: "sendConversationMessage",
  description:
    "Send a message to one of your conversations. Returns the accepted message.",
  input: createConversationMessageBodySchema.extend(conversationIdInput),
  output: acceptedConversationMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    appendConversationMessageForViewer(
      services.app,
      viewer,
      conversationId,
      body,
      services,
      // A dashboard message steers the running Turn, like a Slack mention.
      "interrupt",
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/messages",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
