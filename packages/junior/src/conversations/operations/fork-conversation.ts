import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  forkConversationBodySchema,
  forkConversationResponseSchema,
} from "../schema/fork";
import { forkConversationForViewer } from "../viewer-fork";
import { conversationIdInput } from "./inputs";

/** Start a new Conversation from part of another one. */
export const forkConversationOperation = defineOperation({
  name: "forkConversation",
  description:
    "Start a new conversation from a conversation that you can read. Returns the new conversation id.",
  input: forkConversationBodySchema.extend(conversationIdInput),
  output: forkConversationResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    forkConversationForViewer(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/forks",
    // A Quick question quote is up to 4,000 characters.
    bodyLimit: 32_768,
  },
});
