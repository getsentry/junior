import * as z from "zod";

export const threadReadPositionSchema = z
  .object({ lastReadSeq: z.number().int().nonnegative() })
  .strict();

export type ThreadReadPosition = z.infer<typeof threadReadPositionSchema>;
