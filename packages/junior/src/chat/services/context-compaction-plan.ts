/**
 * The History replacement that a compaction chose, before it is written.
 * Main writes it to the Conversation's events. A caller that commits it
 * itself passes its own `CompactionWrite`.
 */
import { loadConversationProjection } from "@/chat/conversations/projection";
import type { ConversationMessageProvenance } from "@/chat/conversations/provenance";
import type { PiConversationEventProjection } from "@/chat/pi/conversation-events";
import type { PiMessage } from "@/chat/pi/messages";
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

type CompactionData = Extract<HistoryReplacementData, { type: "compaction" }>;

/** A History replacement that a compaction chose, before it is written. */
export interface CompactionPlan {
  replacement: {
    createdAtMs: number;
    data: CompactionData & {
      details: NonNullable<CompactionData["details"]>;
    };
  };
  /** Each replacement message, with its source event seq when it kept one. */
  entries: ReadonlyArray<{
    message: PiMessage;
    sourceEventSeq?: number | undefined;
  }>;
  /** Write only while this History version is current. */
  expectedHistoryVersion?: number;
  /**
   * The caller's pending messages, which `entries` and the replacement leave
   * out. Main's write puts them back at `index` (`compat__pendingMessages`).
   */
  compat__pending: {
    index: number;
    entries: ReadonlyArray<{
      message: PiMessage;
      provenance: ConversationMessageProvenance;
    }>;
  };
}

/**
 * Writes a compaction plan, or keeps it for a caller that commits it itself.
 * A conflict returns `history_conflict`.
 */
export type CompactionWrite = (
  conversationId: string,
  plan: CompactionPlan,
) => Promise<CompactContextResult>;

/** Load the committed history that a compaction reads, unless args hold it. */
export async function loadCommittedHistory(args: {
  committedHistory?: CommittedHistory | undefined;
  conversationId: string;
}): Promise<CommittedHistory> {
  return (
    args.committedHistory ??
    (await loadConversationProjection({ conversationId: args.conversationId }))
  );
}
