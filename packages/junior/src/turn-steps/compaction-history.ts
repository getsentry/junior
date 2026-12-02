// Main's compaction code reads committed history in its projection shape.
// Core's agent history holds the same messages and seqs, so a core Turn
// passes them in instead of loading main's projection.
import { historyItemProvenance } from "@/chat/pi/conversation-events";
import type { CommittedHistory } from "@/chat/services/context-compaction-plan";
import type { AgentHistoryEntry } from "@/core/history/read";

/** The committed history that main's compaction reads, from core's entries. */
export function committedHistoryFromAgentHistory(
  entries: readonly AgentHistoryEntry[],
): CommittedHistory {
  return {
    messages: entries.map((entry) => entry.message),
    provenance: entries.map((entry) => historyItemProvenance(entry.item)),
    seqs: entries.map((entry) => entry.seq),
  };
}
