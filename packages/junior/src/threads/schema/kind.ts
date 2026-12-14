import * as z from "zod";

/** Where a Conversation sits in its tree. See `TERMINOLOGY.md`. */
export const threadKindSchema = z.enum([
  "thread",
  "automation",
  "lead",
  "task",
  "quick_question",
]);
