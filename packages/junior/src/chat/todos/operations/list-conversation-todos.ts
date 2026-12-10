import { defineOperation, readAnnotations } from "@/api/operation";
import { conversationTodosReportSchema } from "@/api/schema/todos";
import { requireConversationTodos } from "../report";
import { conversationIdOnly } from "@/conversations/operations/inputs";

/** List the To-dos of one Conversation. */
export const listConversationTodosOperation = defineOperation({
  name: "listConversationTodos",
  description: "List the to-dos of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationTodosReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationTodos(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/todos" },
});
