import type { AppContext } from "@/app/context-types";
import type { ParentAgentField } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { renderTodoAssignee } from "./prompt";
import { listTodos } from "./store";
import { outputTodo, todoOutputSchema } from "./tool-output";
import {
  isOpenTodoStatus,
  SELF_TODO_ASSIGNEE,
  UPDATE_TODOS_TOOL_NAME,
  type Todo,
} from "./types";

function parentTodo(todo: Todo, conversationId: string) {
  const { assignee } = todo;
  if (assignee.kind === "self") {
    return outputTodo(todo, "parent");
  }
  if (assignee.kind === "agent" && assignee.conversationId === conversationId) {
    return outputTodo(todo, SELF_TODO_ASSIGNEE);
  }
  return outputTodo(todo, renderTodoAssignee(assignee));
}

export function parentTodosField(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,
): ParentAgentField {
  return {
    description: "the parent's open To-dos",
    schema: z
      .array(todoOutputSchema)
      .describe(
        `Open To-dos of the parent. Only on the parent. Assignee self is this conversation, which can set those to done or dropped with ${UPDATE_TODOS_TOOL_NAME}; parent is the parent's own agent.`,
      ),
    async load({
      threadId: conversationId,
      parentThreadId: parentConversationId,
    }) {
      const todos = (await listTodos(app, app.sql, parentConversationId))
        .filter((todo) => isOpenTodoStatus(todo.status))
        .map((todo) => parentTodo(todo, conversationId));
      return todos.length > 0 ? todos : undefined;
    },
  };
}
