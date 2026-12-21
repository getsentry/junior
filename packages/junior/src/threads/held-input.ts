import type { ThreadMessage } from "@/chat/state/thread";
import type { StoredMessageMeta } from "./message-meta";

const HELD_INPUT_REASONS = {
  stop: "stopped conversation",
  limit: "automated Turn limit",
} as const;

const LEGACY_HELD_INPUT_REASON = HELD_INPUT_REASONS.stop;

export function heldInputMessageMeta(
  meta: StoredMessageMeta | undefined,
  reason: keyof typeof HELD_INPUT_REASONS,
): StoredMessageMeta {
  const {
    author: _author,
    explicitMention: _explicitMention,
    ...rest
  } = meta ?? {};
  return {
    ...rest,
    replied: false,
    skippedReason: HELD_INPUT_REASONS[reason],
    heldInput: true,
  };
}

export function isHeldInputMessage(message: ThreadMessage): boolean {
  return (
    message.meta?.heldInput === true ||
    message.meta?.skippedReason === LEGACY_HELD_INPUT_REASON
  );
}
