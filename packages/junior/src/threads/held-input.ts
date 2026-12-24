import type { ThreadMessage } from "@/threads/thread-state";
import type { StoredMessageMeta } from "./message-meta";

const HELD_INPUT_REASONS = {
  stop: "stopped conversation",
  limit: "automated Turn limit",
} as const;

const LEGACY_HELD_INPUT_REASON = HELD_INPUT_REASONS.stop;

export function heldInputMessageMeta(
  meta: StoredMessageMeta | undefined,
  {
    reason,
    fromPerson,
  }: { reason: keyof typeof HELD_INPUT_REASONS; fromPerson: boolean },
): StoredMessageMeta {
  const {
    author: _author,
    explicitMention: _explicitMention,
    ...automated
  } = meta ?? {};
  return {
    ...(fromPerson ? meta : automated),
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
