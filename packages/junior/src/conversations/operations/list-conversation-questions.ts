import { defineOperation, readAnnotations } from "@/api/operation";
import {
  conversationQuestionsQuerySchema,
  conversationQuestionsReportSchema,
} from "../schema/questions";
import { requireConversationQuestions } from "../questions";
import { conversationIdInput } from "./inputs";

/** Read questions of one Conversation by id. */
export const listConversationQuestionsOperation = defineOperation({
  name: "listConversationQuestions",
  description:
    "Read questions of a conversation that you can read, by their ids.",
  input: conversationQuestionsQuerySchema.extend(conversationIdInput),
  output: conversationQuestionsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId, ids }, services) =>
    requireConversationQuestions(services.app, conversationId, ids, viewer),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/questions",
  },
});
