import { hasCompactedThreadContext } from "@/chat/services/context-compaction-marker";
import type { ActiveContextCompactionArgs } from "@/chat/services/context-compaction";
import type {
  CompactionPlan,
  CompactionSource,
  CompactionWrite,
} from "@/chat/services/context-compaction-plan";
import { writeCompactionPlan } from "@/chat/services/context-compaction-swap";
import { historyItemFromPiMessage } from "@/core/history/items";

type PendingMessages = NonNullable<
  ActiveContextCompactionArgs["pendingMessages"]
>;

function insertAt<T>(items: readonly T[], index: number, added: T[]): T[] {
  return [...items.slice(0, index), ...added, ...items.slice(index)];
}

function pendingIndex(
  plan: CompactionPlan,
  mode: ActiveContextCompactionArgs["mode"],
  source: CompactionSource,
): number {
  if (source === "swap" || mode !== "active") {
    return plan.entries.length;
  }
  const summaryIndex = plan.entries.findIndex((entry) =>
    hasCompactedThreadContext([entry.message]),
  );
  if (summaryIndex === -1) {
    throw new Error("A summary's compaction plan has no summary");
  }
  return summaryIndex;
}

function withPendingMessages(
  plan: CompactionPlan,
  pending: PendingMessages,
  index: number,
): CompactionPlan {
  const { data } = plan.replacement;
  return {
    ...plan,
    entries: insertAt(plan.entries, index, pending),
    replacement: {
      ...plan.replacement,
      data: {
        ...data,
        replacementHistory: insertAt(
          data.replacementHistory,
          index,
          pending.map((entry) => ({
            item: historyItemFromPiMessage(entry.message, entry.provenance),
          })),
        ),
      },
    },
  };
}

export function compat__writeCompactionPlan({
  mode,
  pendingMessages = [],
}: Pick<
  ActiveContextCompactionArgs,
  "mode" | "pendingMessages"
>): CompactionWrite {
  return async (app, conversationId, plan, source) =>
    await writeCompactionPlan(
      app,
      conversationId,
      pendingMessages.length === 0
        ? plan
        : withPendingMessages(
            plan,
            pendingMessages,
            pendingIndex(plan, mode, source),
          ),
    );
}
