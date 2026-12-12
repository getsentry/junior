import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  acceptedThreadMessageSchema,
  createThreadMessageBodySchema,
} from "../schema/create";
import { appendThreadMessageForViewer } from "../create";
import { threadIdInput, MESSAGE_BODY_LIMIT } from "./inputs";

/** Send the viewer's Message to one Conversation. */
export const sendThreadMessageOperation = defineOperation({
  name: "sendThreadMessage",
  description:
    "Send a message to one of your conversations. Returns the accepted message.",
  input: createThreadMessageBodySchema.extend(threadIdInput),
  output: acceptedThreadMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { threadId: conversationId, ...body }, services) =>
    appendThreadMessageForViewer(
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
    path: "/api/threads/:threadId/messages",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
