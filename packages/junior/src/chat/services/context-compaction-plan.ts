import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { PiThreadEventProjection } from "@/chat/pi/thread-events";
import type { PiMessage } from "@/core/model/pi-messages";
import type { CompactionEventData } from "./compaction-event";

export interface CompactContextResult {
  compacted: boolean;
  piMessages?: PiMessage[];
  piMessageSeqs?: number[];
  reason?:
    | "below_threshold"
    | "deferred"
    | "history_conflict"
    | "missing_context"
    | "over_input_limit"
    | "over_target"
    | "summary_failed";
}

export type CommittedHistory = Omit<PiThreadEventProjection, "replacementSeq">;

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

export interface CompactionPlan {
  replacement: {
    createdAtMs: number;
    data: Omit<CompactionEventData, "details"> & { details: CompactionDetails };
  };
  entries: ReadonlyArray<{
    message: PiMessage;
    sourceEventSeq?: number | undefined;
  }>;
  expectedHistoryVersion?: number;
}

export type CompactionSource = "summary" | "swap";

export type CompactionWrite = (
  app: Pick<AppContext, "stores">,
  threadId: string,
  plan: CompactionPlan,
  source: CompactionSource,
) => Promise<CompactContextResult>;
