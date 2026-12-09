// The stored data of History replacement events, as main writes and reads
// them. Core reads only their type and replacement history
// (`core/history/items.ts`), and stores the rest as the host gives it.
import * as z from "zod";
import { replacementHistorySchema } from "@/core/history/items";

// Model profiles are retired. Stored rows may still carry `modelProfile`.
const legacyModelProfileSchema = z.string().min(1).optional();

/** The data of a compaction event: a History replacement with its summary. */
export const compactionEventDataSchema = z
  .object({
    type: z.literal("compaction"),
    modelProfile: legacyModelProfileSchema,
    modelId: z.string().min(1),
    // Why and how main compacted. `compactionDetailsSchema` parses it.
    details: z.record(z.string(), z.unknown()).optional(),
    // Estimated cost of the summary requests. A swap of a prepared summary
    // makes no model call, so it has none.
    costUsd: z.number().finite().nonnegative().optional(),
    summary: z.string().min(1).optional(),
    replacementHistory: replacementHistorySchema,
  })
  .strict();

/** The data of one compaction event. */
export type CompactionEventData = z.output<typeof compactionEventDataSchema>;

// Model handoff is retired. Stored handoff rows still start a History version,
// so replay reads their replacement history. Nothing writes new ones.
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

/** The data of every stored History replacement event, for main's readers. */
export const storedReplacementDataSchema = z.discriminatedUnion("type", [
  compactionEventDataSchema,
  legacyHandoffEventDataSchema,
]);

/** A compaction event to write, with its creation time. */
export const compactionReplacementSchema = z
  .object({
    data: compactionEventDataSchema,
    createdAtMs: z.number().finite(),
  })
  .strict();

/** One compaction event to write. */
export type CompactionReplacement = z.output<
  typeof compactionReplacementSchema
>;
