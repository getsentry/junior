import * as z from "zod";

export const threadKindSchema = z.enum([
  "thread",
  "automation",
  "lead",
  "task",
  "quick_question",
]);
