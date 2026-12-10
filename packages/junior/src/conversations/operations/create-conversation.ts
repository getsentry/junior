import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  acceptedConversationMessageSchema,
  createConversationBodySchema,
} from "../schema/create";
import { createConversationForViewer } from "../create";
import { MESSAGE_BODY_LIMIT } from "./inputs";

/** Start a Conversation with the viewer's first Message. */
export const createConversationOperation = defineOperation({
  name: "createConversation",
  description:
    "Start a conversation with your first message. Returns the conversation and the accepted message.",
  input: createConversationBodySchema,
  output: acceptedConversationMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, body, services) =>
    createConversationForViewer(services.app, viewer, body, services),
  api: {
    method: "POST",
    path: "/api/conversations",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
