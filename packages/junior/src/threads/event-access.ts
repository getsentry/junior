import { canReadThread } from "@/threads/access";
import type { ThreadEvent } from "@/threads/history";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

export async function assertCanReadThreadEvents(
  context: ToolRuntimeContext,
  conversationId: string,
): Promise<void> {
  const notAccessible = new ToolInputError(
    `Conversation events are not accessible: ${conversationId}. Check conversation_id, or search Conversations to find one that you can read.`,
  );
  const [readable, target] = await Promise.all([
    canReadThread(context.app.sql.db(), context.conversationId, conversationId),
    context.app.stores.conversations.get({ conversationId }),
  ]);
  if (!readable || !target) {
    throw notAccessible;
  }
  if (target.transcriptPurgedAtMs !== undefined) {
    throw new ToolInputError(
      `Conversation transcript was purged: ${conversationId}. No change to the call can fix this.`,
    );
  }
}

export function stripReplacementHistory(
  data: ThreadEvent["data"],
): ThreadEvent["data"] | Record<string, unknown> {
  if (data.type === "unknown") {
    return {
      ...data,
      payload: stripReplacementHistoryField(data.payload),
    };
  }
  if (data.type === "compaction" || data.type === "handoff") {
    return stripReplacementHistoryField(data) as Record<string, unknown>;
  }
  return data;
}

function stripReplacementHistoryField(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const { replacementHistory, ...rest } = value as Record<string, unknown>;
  if (replacementHistory === undefined) {
    return value;
  }
  return {
    ...rest,
    replacement_history_count: Array.isArray(replacementHistory)
      ? replacementHistory.length
      : 0,
  };
}
