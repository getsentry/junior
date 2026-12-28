import * as z from "zod";
import { TODO_STATUSES } from "@/db/schema/todo-status";

const todoAssigneeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("self") }).strict(),
  z
    .object({
      kind: z.literal("agent"),
      threadId: z.string().min(1),
      name: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("user"),
      name: z.string().min(1).optional(),
      viewer: z.literal(true).optional(),
    })
    .strict(),
]);

export const threadTodoSchema = z
  .object({
    id: z.number().int().positive(),
    title: z.string().min(1).optional(),
    notes: z.string().min(1).optional(),
    status: z.enum(TODO_STATUSES),
    assignee: todoAssigneeSchema,
    changedBy: z.string().min(1).optional(),
    redacted: z.literal(true).optional(),
    updatedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.title === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "To-do title must be text or explicitly redacted",
      });
    }
  });

export const threadTodosReportSchema = z
  .object({
    threadId: z.string().min(1),
    todos: z.array(threadTodoSchema),
  })
  .strict();

export type ThreadTodo = z.infer<typeof threadTodoSchema>;
export type ThreadTodosReport = z.infer<typeof threadTodosReportSchema>;
