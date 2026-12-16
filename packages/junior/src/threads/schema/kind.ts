import * as z from "zod";

export const threadKindSchema = z.enum([
  "thread",
  "automation",
  "lead",
  "artifact",
  "task",
  "quick_question",
]);
