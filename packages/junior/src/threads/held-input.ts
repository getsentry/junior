import type { ThreadMessage } from "@/chat/state/thread";

export const HELD_INPUT_SKIP_REASONS = {
  stop: "stopped conversation",
  limit: "automated turn limit",
} as const;

const heldSkipReasons = new Set<unknown>(
  Object.values(HELD_INPUT_SKIP_REASONS),
);

export function isHeldInputMessage(message: ThreadMessage): boolean {
  return heldSkipReasons.has(message.meta?.skippedReason);
}
