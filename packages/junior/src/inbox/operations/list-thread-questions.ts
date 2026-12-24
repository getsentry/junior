import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  threadQuestionsQuerySchema,
  threadQuestionsReportSchema,
} from "@/inbox/schema";
import { requireThreadQuestions } from "@/inbox/thread-questions";
import { threadIdInput } from "@/threads/operations/inputs";

export const listThreadQuestionsOperation = defineOperation({
  name: "listThreadQuestions",
  description:
    "Read questions of a conversation that you can read, by their ids.",
  input: threadQuestionsQuerySchema.extend(threadIdInput),
  output: threadQuestionsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId, ids }, services) =>
    requireThreadQuestions(services.app, threadId, ids, viewer),
  api: {
    method: "GET",
    path: "/api/threads/:threadId/questions",
  },
});
