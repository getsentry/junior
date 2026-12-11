import { defineOperation, readAnnotations } from "@/api/operation";
import { threadTodosReportSchema } from "@/api/schema/todos";
import { requireThreadTodos } from "../report";
import { threadIdOnly } from "@/threads/operations/inputs";

/** List the To-dos of one Conversation. */
export const listThreadTodosOperation = defineOperation({
  name: "listConversationTodos",
  description: "List the to-dos of a conversation that you can read.",
  input: threadIdOnly,
  output: threadTodosReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireThreadTodos(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/todos" },
});
