import type { AgentRunResult } from "@/chat/services/turn-result";
import type { ThreadState } from "@/chat/state/thread";
import type { ThreadStatePatch } from "@/chat/runtime/thread-state";
import { markTurnCompleted } from "@/chat/runtime/turn";
import { markThreadMessage } from "@/chat/services/thread-memory";
import { clearPendingAuth } from "@/chat/services/pending-auth";

/** Build state after destination delivery or intentional no-reply completion. */
export function buildDeliveredTurnStatePatch(args: {
  conversation: ThreadState;
  reply: AgentRunResult;
  sessionId: string;
  userMessageId?: string | undefined;
}): ThreadStatePatch & { conversation: ThreadState } {
  const thread = structuredClone(args.conversation);
  clearPendingAuth(thread, args.sessionId);
  markThreadMessage(thread, args.userMessageId, {
    replied: true,
    skippedReason: undefined,
  });
  markTurnCompleted({
    conversation: thread,
    nowMs: Date.now(),
    sessionId: args.sessionId,
  });

  return {
    conversation: thread,
    sandboxRef: args.reply.sandboxRef,
  };
}
