import type { ThreadsContext } from "@/threads/context";
import type { PiThreadEventProjection } from "@/threads/pi-messages";
import type { PiMessage } from "@/core/model/pi-messages";
import type {
  CompactionDetails,
  CompactionEventData,
} from "@/threads/compaction-event";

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
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  plan: CompactionPlan,
  source: CompactionSource,
) => Promise<CompactContextResult>;
