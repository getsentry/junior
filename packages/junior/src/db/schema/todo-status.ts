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
