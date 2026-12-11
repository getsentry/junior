import { defineOperation, readAnnotations } from "@/api/operation";
import {
  threadQuestionsQuerySchema,
  threadQuestionsReportSchema,
} from "../schema/questions";
import { requireThreadQuestions } from "../questions";
import { threadIdInput } from "./inputs";

/** Read questions of one Conversation by id. */
export const listThreadQuestionsOperation = defineOperation({
  name: "listConversationQuestions",
  description:
    "Read questions of a conversation that you can read, by their ids.",
  input: threadQuestionsQuerySchema.extend(threadIdInput),
  output: threadQuestionsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId, ids }, services) =>
    requireThreadQuestions(services.app, conversationId, ids, viewer),
  api: {
    method: "GET",
    path: "/api/conversations/:conversationId/questions",
  },
});
