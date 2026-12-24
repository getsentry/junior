import * as z from "zod";
import type { Todo } from "@/chat/todos/types";
import { TODO_STATUSES } from "@/db/schema/todo-status";

const TODO_REF_PREFIX = "TODO-";

export function todoRef(id: number): string {
  return `${TODO_REF_PREFIX}${id}`;
}

export const todoRefSchema = z
  .string()
  .trim()
  .regex(
    new RegExp(`^${TODO_REF_PREFIX}[1-9]\\d*$`),
    `Use a To-do reference such as ${TODO_REF_PREFIX}12.`,
  );

export function parseTodoRef(ref: string): number {
  return Number(ref.trim().slice(TODO_REF_PREFIX.length));
}

export const todoOutputSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    notes: z.string().optional(),
    status: z.enum(TODO_STATUSES),
    assignee: z.string(),
  })
  .strict();

export function outputTodo(
  todo: Todo,
  assignee: string,
): z.output<typeof todoOutputSchema> {
  return {
    id: todoRef(todo.id),
    title: todo.title,
    ...(todo.notes ? { notes: todo.notes } : undefined),
    status: todo.status,
    assignee,
  };
}
