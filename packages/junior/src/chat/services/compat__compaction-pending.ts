// Main's History keeps a Turn's pending messages, such as its new
// instruction, in a compaction's replacement. A core Turn commits them
// after the replacement, so the shared plan leaves them out. Delete this
// with main's agent loop.
import { hasCompactedConversationContext } from "@/chat/services/context-compaction-marker";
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

/** Where main's History holds the pending messages in the replacement. */
function pendingIndex(
  plan: CompactionPlan,
  mode: ActiveContextCompactionArgs["mode"],
  source: CompactionSource,
): number {
  if (source === "swap" || mode !== "active") {
    return plan.entries.length;
  }
  // Mid-Turn, the steering comes before the new summary.
  const summaryIndex = plan.entries.findIndex((entry) =>
    hasCompactedConversationContext([entry.message]),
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

/**
 * Main's compaction write: `writeCompactionPlan` with the Turn's pending
 * messages put back in the replacement where main's History holds them.
 */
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
