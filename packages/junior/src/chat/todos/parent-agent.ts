import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { ParentAgentField } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { renderTodoAssignee } from "./prompt";
import { listTodos } from "./store";
import { outputTodo, todoOutputSchema } from "./tool-output";
import { SELF_TODO_ASSIGNEE, UPDATE_TODOS_TOOL_NAME, type Todo } from "./types";
import { isOpenTodoStatus } from "@/db/schema/todo-status";

function parentTodo(todo: Todo, threadId: string) {
  const { assignee } = todo;
  if (assignee.kind === "self") {
    return outputTodo(todo, "parent");
  }
  if (assignee.kind === "agent" && assignee.threadId === threadId) {
    return outputTodo(todo, SELF_TODO_ASSIGNEE);
  }
  return outputTodo(todo, renderTodoAssignee(assignee));
}

export function parentTodosField(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
): ParentAgentField {
  return {
    description: "the parent's open To-dos",
    schema: z
      .array(todoOutputSchema)
      .describe(
        `Open To-dos of the parent. Only on the parent. Assignee self is this conversation, which can set those to done or dropped with ${UPDATE_TODOS_TOOL_NAME}; parent is the parent's own agent.`,
      ),
    async load({ threadId, parentThreadId }) {
      const todos = (await listTodos(app, app.sql, parentThreadId))
        .filter((todo) => isOpenTodoStatus(todo.status))
        .map((todo) => parentTodo(todo, threadId));
      return todos.length > 0 ? todos : undefined;
    },
  };
}
