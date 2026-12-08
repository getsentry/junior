/**
 * The History replacement that a compaction chose, before it is written.
 * Main writes it to the Conversation's events. A caller that commits it
 * itself passes its own `CompactionWrite`.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { PiConversationEventProjection } from "@/chat/pi/conversation-events";
import type { PiMessage } from "@/core/model/pi-messages";
import type { HistoryReplacementData } from "@/core/history/items";

/** Outcome of one compaction attempt. */
export interface CompactContextResult {
  compacted: boolean;
  piMessages?: PiMessage[];
  /**
   * Event seq of each replacement message: its source seq when it kept one,
   * otherwise the seq of the compaction event.
   */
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

/** Each committed message of the current History version, with its source. */
export type CommittedHistory = Omit<
  PiConversationEventProjection,
  "replacementSeq"
>;

/**
 * Why main compacted a history, and the sizes it measured. Core stores it as
 * opaque compaction details; main parses it when it reads them.
 */
export const compactionDetailsSchema = z
  .object({
    reason: z.literal("capacity"),
    estimatedInputTokens: z.number().int().nonnegative(),
    replacementInputTokens: z.number().int().nonnegative().optional(),
    triggerTokens: z.number().int().nonnegative(),
    inputLimitTokens: z.number().int().positive(),
    inputMessageCount: z.number().int().nonnegative(),
    retainedMessageCount: z.number().int().nonnegative(),
    summaryChars: z.number().int().nonnegative(),
  })
  .strict();

/** Main's details of one compaction. */
export type CompactionDetails = z.output<typeof compactionDetailsSchema>;

type CompactionData = Extract<HistoryReplacementData, { type: "compaction" }>;

/** A History replacement that a compaction chose, before it is written. */
export interface CompactionPlan {
  replacement: {
    createdAtMs: number;
    data: Omit<CompactionData, "details"> & { details: CompactionDetails };
  };
  /** Each replacement message, with its source event seq when it kept one. */
  entries: ReadonlyArray<{
    message: PiMessage;
    sourceEventSeq?: number | undefined;
  }>;
  /** Write only while this History version is current. */
  expectedHistoryVersion?: number;
}

/** Which compaction made a plan: a new summary or a prepared one. */
export type CompactionSource = "summary" | "swap";

/**
 * Writes a compaction plan, or keeps it for a caller that commits it itself.
 * A conflict returns `history_conflict`.
 */
export type CompactionWrite = (
  app: Pick<AppContext, "stores">,
  conversationId: string,
  plan: CompactionPlan,
  source: CompactionSource,
) => Promise<CompactContextResult>;
