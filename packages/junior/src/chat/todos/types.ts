export const TODO_STATUSES = [
  "open",
  "in_progress",
  "done",
  "dropped",
] as const;

export type TodoStatus = (typeof TODO_STATUSES)[number];

export type ClosedTodoStatus = Extract<TodoStatus, "done" | "dropped">;

export const OPEN_TODO_STATUSES = [
  "open",
  "in_progress",
] as const satisfies readonly TodoStatus[];

export function isOpenTodoStatus(status: TodoStatus): boolean {
  return status === "open" || status === "in_progress";
}

export const TODOS_REGISTRATION_NAME = "todos";

export const UPDATE_TODOS_TOOL_NAME = `${TODOS_REGISTRATION_NAME}_updateTodos`;

export const SELF_TODO_ASSIGNEE = "self";

export type TodoAssignee =
  | { kind: "self" }
  | { kind: "agent"; conversationId: string; name?: string | undefined }
  | {
      kind: "user";
      userId: string;
      email: string;
      name?: string | undefined;
    };

export interface Todo {
  id: number;
  title: string;
  notes?: string | undefined;
  status: TodoStatus;
  assignee: TodoAssignee;
  version: number;
  changedBy?:
    | { userId: string; email: string; name?: string | undefined }
    | undefined;
  changedByAgent?:
    | { conversationId: string; name?: string | undefined }
    | undefined;
  createdAtMs: number;
  updatedAtMs: number;
}
