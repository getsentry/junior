import * as z from "zod";
import { replacementHistorySchema } from "@/core/history/items";

const legacyModelProfileSchema = z.string().min(1).optional();

export const compactionEventDataSchema = z
  .object({
    type: z.literal("compaction"),
    modelProfile: legacyModelProfileSchema,
    modelId: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    costUsd: z.number().finite().nonnegative().optional(),
    summary: z.string().min(1).optional(),
    replacementHistory: replacementHistorySchema,
  })
  .strict();

export type CompactionEventData = z.output<typeof compactionEventDataSchema>;

const legacyHandoffEventDataSchema = z
  .object({
    type: z.literal("handoff"),
    modelProfile: legacyModelProfileSchema,
    modelId: z.string().min(1),
    reasoningLevel: z.string().min(1).optional(),
    triggeringToolCallId: z.string().min(1).optional(),
    summary: z.string().min(1).optional(),
    replacementHistory: replacementHistorySchema,
  })
  .strict();

export const storedReplacementDataSchema = z.discriminatedUnion("type", [
  compactionEventDataSchema,
  legacyHandoffEventDataSchema,
]);

export const compactionReplacementSchema = z
  .object({
    data: compactionEventDataSchema,
    createdAtMs: z.number().finite(),
  })
  .strict();

export type CompactionReplacement = z.output<
  typeof compactionReplacementSchema
>;

export const compactionDetailsSchema = z
  .object({
    reason: z.enum(["capacity", "distillation"]),
    estimatedInputTokens: z.number().int().nonnegative(),
    replacementInputTokens: z.number().int().nonnegative().optional(),
    triggerTokens: z.number().int().nonnegative(),
    inputLimitTokens: z.number().int().positive(),
    inputMessageCount: z.number().int().nonnegative(),
    retainedMessageCount: z.number().int().nonnegative(),
    summaryChars: z.number().int().nonnegative(),
  })
  .strict();

export type CompactionDetails = z.output<typeof compactionDetailsSchema>;
