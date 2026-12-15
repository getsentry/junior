import * as z from "zod";
import { usageSchema } from "@/usage-schema";

/**
 * The part of a Thread total that its child agents spent, at any depth.
 * Present only when the Thread has child agents. The Thread's own
 * part is the total minus this part.
 */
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
