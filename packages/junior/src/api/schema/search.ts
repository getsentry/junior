import * as z from "zod";
import { TODO_STATUSES } from "@/db/schema/todo-status";

const SEARCH_SOURCES = [
  "inboxItems",
  "automations",
  "memories",
  "todos",
] as const;

export type SearchSource = (typeof SEARCH_SOURCES)[number];

export const searchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100),
    sources: z
      .string()
      .transform((value) => [...new Set(value.split(","))])
      .pipe(z.array(z.enum(SEARCH_SOURCES)).min(1)),
  })
  .strict();

export const searchInboxItemSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(["open", "done", "dismissed"]),
    title: z.string(),
  })
  .strict();

export const searchAutomationSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["scheduled", "event"]),
    status: z.enum(["active", "blocked", "paused", "completed"]),
    title: z.string(),
  })
  .strict();

export const searchMemorySchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
  })
  .strict();

export const searchTodoSchema = z
  .object({
    threadId: z.string().min(1),
    id: z.number().int(),
    status: z.enum(TODO_STATUSES),
    title: z.string(),
  })
  .strict();

export const searchReportSchema = z
  .object({
    automations: z.array(searchAutomationSchema).optional(),
    inboxItems: z.array(searchInboxItemSchema).optional(),
    memories: z.array(searchMemorySchema).optional(),
    todos: z.array(searchTodoSchema).optional(),
  })
  .strict();

export type SearchAutomation = z.infer<typeof searchAutomationSchema>;
export type SearchInboxItem = z.infer<typeof searchInboxItemSchema>;
export type SearchMemory = z.infer<typeof searchMemorySchema>;
export type SearchTodo = z.infer<typeof searchTodoSchema>;
export type SearchReport = z.infer<typeof searchReportSchema>;
