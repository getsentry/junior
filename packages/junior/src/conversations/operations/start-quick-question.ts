import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  startQuickQuestionBodySchema,
  startQuickQuestionResponseSchema,
} from "../schema/quick-question";
import { startQuickQuestionForViewer } from "../quick-question";
import { conversationIdInput } from "./inputs";

/** Start a Quick question about one reply of a Conversation. */
export const startQuickQuestionOperation = defineOperation({
  name: "startQuickQuestion",
  description:
    "Ask a side question about text in one reply of a conversation that you can read. Starts a private, read-only conversation with the history through that reply, and returns its id. Send the question to it as a message.",
  input: startQuickQuestionBodySchema.extend(conversationIdInput),
  output: startQuickQuestionResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    startQuickQuestionForViewer(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/quick-questions",
    // A quote is up to 4,000 characters.
    bodyLimit: 32_768,
  },
});
