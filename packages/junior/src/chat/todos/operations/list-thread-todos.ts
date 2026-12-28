import { defineOperation, readAnnotations } from "@/operations/operation";
import { threadTodosReportSchema } from "@/chat/todos/schema";
import { requireThreadTodos } from "../report";
import { threadIdOnly } from "@/threads/operations/inputs";

export const listThreadTodosOperation = defineOperation({
  name: "listThreadTodos",
  description: "List the to-dos of a conversation that you can read.",
  input: threadIdOnly,
  output: threadTodosReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId }, services) =>
    requireThreadTodos(services.app, threadId, { viewer }),
  api: { method: "GET", path: "/api/threads/:threadId/todos" },
});
