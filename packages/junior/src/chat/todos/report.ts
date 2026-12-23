import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { User } from "@sentry/junior-plugin-api";
import { listTodos } from "./store";
import type { Todo } from "./types";
import { isOpenTodoStatus } from "@/db/schema/todo-status";
import { throwApiError } from "@/operations/http";
import { type ThreadTodo, type ThreadTodosReport } from "./schema";
import { readThreadAccessFromSql } from "@/threads/access";

function reportTodo(
  todo: Todo,
  canViewPrivateContent: boolean,
  viewer: User | undefined,
): ThreadTodo {
  const { assignee } = todo;
  const forViewer =
    assignee.kind === "user" &&
    viewer !== undefined &&
    assignee.userId === viewer.id
      ? { viewer: true as const }
      : undefined;
  return {
    id: todo.id,
    status: todo.status,
    updatedAt: new Date(todo.updatedAtMs).toISOString(),
    ...(canViewPrivateContent
      ? {
          title: todo.title,
          ...(todo.notes ? { notes: todo.notes } : undefined),
          assignee:
            assignee.kind === "user"
              ? {
                  kind: "user",
                  name: assignee.name ?? assignee.email,
                  ...forViewer,
                }
              : assignee.kind === "agent"
                ? {
                    kind: "agent",
                    threadId: assignee.threadId,
                    ...(assignee.name ? { name: assignee.name } : undefined),
                  }
                : assignee,
          ...(todo.changedBy
            ? { changedBy: todo.changedBy.name ?? todo.changedBy.email }
            : todo.changedByAgent?.name
              ? { changedBy: todo.changedByAgent.name }
              : undefined),
        }
      : {
          assignee:
            assignee.kind === "agent"
              ? { kind: "agent", threadId: assignee.threadId }
              : assignee.kind === "user"
                ? { kind: "user", ...forViewer }
                : { kind: assignee.kind },
          redacted: true as const,
        }),
  };
}

export async function requireThreadTodos(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  threadId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ThreadTodosReport> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) throwApiError(404, "Thread not found.");

  const [accessByThread, todos] = await Promise.all([
    readThreadAccessFromSql(app.sql.db(), [threadId], options.viewer),
    listTodos(app, app.sql, threadId),
  ]);
  const canViewPrivateContent =
    accessByThread.get(threadId)?.canViewPrivateContent ?? false;
  const closed = todos
    .filter((todo) => !isOpenTodoStatus(todo.status))
    .sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  return {
    threadId,
    todos: [
      ...todos.filter((todo) => isOpenTodoStatus(todo.status)),
      ...closed,
    ].map((todo) => reportTodo(todo, canViewPrivateContent, options.viewer)),
  };
}
