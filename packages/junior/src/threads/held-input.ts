import type { ThreadMessage } from "@/chat/state/thread";

export const STOPPED_THREAD_SKIP_REASON = "stopped conversation";

export function isHeldInputMessage(message: ThreadMessage): boolean {
  return message.meta?.skippedReason === STOPPED_THREAD_SKIP_REASON;
}
