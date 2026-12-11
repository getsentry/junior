import { defineOperation, writeAnnotations } from "@/api/operation";
import { publishConversationResponseSchema } from "../schema/publish";
import { publishConversationForViewer } from "../viewer-publish";
import { conversationIdOnly } from "./inputs";

/** Make one private root Conversation and its children public. */
export const publishConversationOperation = defineOperation({
  name: "publishConversation",
  description:
    "Make one of your private conversations public, with its child agents. It leaves its Slack thread for good.",
  input: conversationIdOnly,
  output: publishConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId }, services) =>
    publishConversationForViewer(services.app, viewer, conversationId),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/publish",
  },
});
