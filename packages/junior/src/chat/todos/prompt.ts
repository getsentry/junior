import type { PromptHistoryMessage } from "@sentry/junior-plugin-api";
import { todoRef } from "./tool-output";
import {
  SELF_TODO_ASSIGNEE,
  UPDATE_TODOS_TOOL_NAME,
  type Todo,
  type TodoAssignee,
} from "./types";
import { isOpenTodoStatus } from "@/db/schema/todo-status";

const VERSION_LINE = /^To-do version (\d+)\./;

export function renderTodoAssignee(assignee: TodoAssignee): string {
  switch (assignee.kind) {
    case "self":
      return SELF_TODO_ASSIGNEE;
    case "agent":
      return assignee.name ?? assignee.threadId;
    case "user":
      return assignee.email;
  }
}

function renderAuthor(todo: Todo): string | undefined {
  if (todo.changedBy) {
    const { email, name } = todo.changedBy;
    return name ? `${name} (${email})` : email;
  }
  if (todo.changedByAgent) {
    return `child agent ${todo.changedByAgent.name ?? todo.changedByAgent.threadId}`;
  }
  return undefined;
}

function renderTodo(todo: Todo, withAuthor: boolean): string {
  const author = withAuthor ? renderAuthor(todo) : undefined;
  const fields = [
    todo.status,
    `assignee ${renderTodoAssignee(todo.assignee)}`,
    ...(author ? [`changed by ${author}`] : []),
  ];
  const notes = todo.notes ? `\n  Notes: ${todo.notes}` : "";
  return `- ${todoRef(todo.id)} (${fields.join(", ")}): ${todo.title}${notes}`;
}

function todosVersion(todos: readonly Todo[]): number {
  return Math.max(...todos.map((todo) => todo.version));
}

function contributionsVersion(message: PromptHistoryMessage): number {
  if (message.type !== "context" && message.type !== "summary") return 0;
  let seen = 0;
  for (const text of message.contributions) {
    const version = VERSION_LINE.exec(text)?.[1];
    if (version) seen = Math.max(seen, Number(version));
  }
  return seen;
}

export function latestSeenTodosVersion(
  messages: readonly PromptHistoryMessage[],
): number {
  let seen = 0;
  for (const message of messages) {
    seen = Math.max(seen, contributionsVersion(message));
  }
  return seen;
}

export function renderTodoDelta(
  todos: readonly Todo[],
  seenVersion: number,
): string | null {
  const changed = todos.filter(
    (todo) =>
      (todo.changedBy || todo.changedByAgent) && todo.version > seenVersion,
  );
  if (changed.length === 0) return null;
  return [
    `To-do version ${todosVersion(todos)}. Others changed these To-dos since you last saw them. Each To-do shows its current fields.`,
    ...changed.map((todo) => renderTodo(todo, true)),
  ].join("\n");
}

export function renderTodosSnapshot(todos: readonly Todo[]): string | null {
  if (todos.length === 0) return null;
  const open = todos.filter((todo) => isOpenTodoStatus(todo.status));
  return [
    `To-do version ${todosVersion(todos)}. ${
      open.length > 0 ? "Your open To-dos." : "You have no open To-dos."
    }`,
    ...open.map((todo) => renderTodo(todo, false)),
  ].join("\n");
}

const TODOS_REVIEW_INTERVAL = 3;

function isInput(message: PromptHistoryMessage): boolean {
  return message.type === "input" || message.type === "summary";
}

function showsTodos(message: PromptHistoryMessage): boolean {
  if (message.type === "tool_result") {
    return !message.is_error && message.tool_name === UPDATE_TODOS_TOOL_NAME;
  }
  return contributionsVersion(message) > 0;
}

export function renderTodosReview(
  todos: readonly Todo[],
  messages: readonly PromptHistoryMessage[],
): string | null {
  const open = todos.filter((todo) => isOpenTodoStatus(todo.status));
  if (open.length === 0) return null;
  let inputs = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (showsTodos(message)) return null;
    if (isInput(message)) inputs += 1;
    if (inputs >= TODOS_REVIEW_INTERVAL) break;
  }
  if (inputs < TODOS_REVIEW_INTERVAL) return null;
  return [
    `To-do version ${todosVersion(todos)}. These To-dos are still open. Close each one whose work ended.`,
    ...open.map((todo) => renderTodo(todo, false)),
  ].join("\n");
}
