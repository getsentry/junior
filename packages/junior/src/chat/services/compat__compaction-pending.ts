// Main's History keeps a Turn's pending messages, such as its new
// instruction, inside a compaction's replacement. A core Turn commits them
// after the replacement, so the shared plan leaves them out. Delete this
// with main's agent loop.
import type { CompactionPlan } from "@/chat/services/context-compaction-plan";
import { historyItemFromPiMessage } from "@/core/history/items";

function insertAt<T>(items: readonly T[], index: number, added: T[]): T[] {
  return [...items.slice(0, index), ...added, ...items.slice(index)];
}

/** The plan with its pending messages back in its replacement. */
export function compat__pendingMessages(plan: CompactionPlan): CompactionPlan {
  const { index, entries: pending } = plan.compat__pending;
  if (pending.length === 0) {
    return plan;
  }
  const { data } = plan.replacement;
  return {
    ...plan,
    entries: insertAt(plan.entries, index, [...pending]),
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
    compat__pending: { index, entries: [] },
  };
}
