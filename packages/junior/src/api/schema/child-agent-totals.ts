import * as z from "zod";
import { usageSchema } from "@/usage-schema";

export const threadChildAgentTotalsSchema = z
  .object({
    auxiliaryCostUsd: z.number().finite().nonnegative().optional(),
    count: z.number().int().positive(),
    cumulativeDurationMs: z.number(),
    cumulativeUsage: usageSchema.optional(),
  })
  .strict();

export type ThreadChildAgentTotals = z.infer<
  typeof threadChildAgentTotalsSchema
>;
