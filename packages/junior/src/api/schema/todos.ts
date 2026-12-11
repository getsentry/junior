import * as z from "zod";
import { TODO_STATUSES } from "@/chat/todos/types";

const todoAssigneeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("self") }).strict(),
  z
    .object({
      kind: z.literal("agent"),
      threadId: z.string().min(1),
      /** Deprecated: use `threadId`. */
      conversationId: z.string().min(1).optional().meta({ deprecated: true }),
      name: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("user"),
      name: z.string().min(1).optional(),
      /** The To-do is assigned to the person who reads it. */
      viewer: z.literal(true).optional(),
    })
    .strict(),
]);

/**
 * One To-do of a Conversation. Viewers who cannot see private content
 * get the status, assignee kind, and times, but not the title, notes, or
 * names.
 */
export const threadTodoSchema = z
  .object({
    id: z.number().int().positive(),
    title: z.string().min(1).optional(),
    notes: z.string().min(1).optional(),
    status: z.enum(TODO_STATUSES),
    assignee: todoAssigneeSchema,
    /** Name of the person who made the latest change. */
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

/** The open To-dos of one Conversation, then every closed one. */
export const threadTodosReportSchema = z
  .object({
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    todos: z.array(threadTodoSchema),
  })
  .strict();

export type ThreadTodo = z.infer<typeof threadTodoSchema>;
export type ThreadTodosReport = z.infer<typeof threadTodosReportSchema>;
