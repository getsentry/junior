import * as z from "zod";

export const threadCatchUpBodySchema = z
  .object({
    afterSeq: z.number().int().nonnegative(),
    throughSeq: z.number().int().nonnegative(),
  })
  .strict()
  .refine((range) => range.throughSeq > range.afterSeq, {
    message: "throughSeq must be after afterSeq.",
  });

export const threadCatchUpSchema = z
  .object({
    needsYou: z.string().min(1).optional(),
    summary: z.string().min(1),
  })
  .strict();

export type ThreadCatchUpBody = z.infer<typeof threadCatchUpBodySchema>;
export type ThreadCatchUp = z.infer<typeof threadCatchUpSchema>;
