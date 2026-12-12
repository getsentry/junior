import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { listTodos } from "./store";
import { isOpenTodoStatus, type Todo } from "./types";
import { throwApiError } from "@/api/http";
import { type ThreadTodo, type ThreadTodosReport } from "@/api/schema/todos";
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
                    threadId: assignee.conversationId,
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
              ? { kind: "agent", threadId: assignee.conversationId }
              : assignee.kind === "user"
                ? { kind: "user", ...forViewer }
                : { kind: assignee.kind },
          redacted: true as const,
        }),
  };
}

/**
 * Load the To-dos of one Conversation: every open To-do, then every closed
 * one, newest first. Throws a standard API not-found error. Viewers who
 * cannot see private content get no titles, notes, or names.
 */
export async function requireThreadTodos(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ThreadTodosReport> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) throwApiError(404, "Conversation not found.");

  const [accessByConversation, todos] = await Promise.all([
    readThreadAccessFromSql(app.sql.db(), [conversationId], options.viewer),
    listTodos(app, app.sql, conversationId),
  ]);
  const canViewPrivateContent =
    accessByConversation.get(conversationId)?.canViewPrivateContent ?? false;
  const closed = todos
    .filter((todo) => !isOpenTodoStatus(todo.status))
    .sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  return {
    threadId: conversationId,
    todos: [
      ...todos.filter((todo) => isOpenTodoStatus(todo.status)),
      ...closed,
    ].map((todo) => reportTodo(todo, canViewPrivateContent, options.viewer)),
  };
}
