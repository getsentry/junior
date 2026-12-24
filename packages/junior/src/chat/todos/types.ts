import type { TodoStatus } from "@/db/schema/todo-status";

export const TODOS_REGISTRATION_NAME = "todos";

export const UPDATE_TODOS_TOOL_NAME = `${TODOS_REGISTRATION_NAME}_updateTodos`;

export const SELF_TODO_ASSIGNEE = "self";

export type TodoAssignee =
  | { kind: "self" }
  | { kind: "agent"; threadId: string; name?: string | undefined }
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
  changedByAgent?: { threadId: string; name?: string | undefined } | undefined;
  createdAtMs: number;
  updatedAtMs: number;
}
