import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  acceptedThreadMessageSchema,
  createThreadBodySchema,
} from "../schema/create";
import { createThreadForViewer } from "../create";
import { MESSAGE_BODY_LIMIT } from "./inputs";

/** Start a Conversation with the viewer's first Message. */
export const createThreadOperation = defineOperation({
  name: "createConversation",
  description:
    "Start a conversation with your first message. Returns the conversation and the accepted message.",
  input: createThreadBodySchema,
  output: acceptedThreadMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, body, services) =>
    createThreadForViewer(services.app, viewer, body, services),
  api: {
    method: "POST",
    path: "/api/conversations",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
