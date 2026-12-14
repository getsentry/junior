import { createHash } from "node:crypto";

const LOCK_PREFIX = "junior:child_agents";

/**
 * Return the SQL lock that one parent Conversation takes to start, message,
 * or stop its child agents.
 */
export function getChildAgentLockName(parentThreadId: string): string {
  return `${LOCK_PREFIX}:${parentThreadId}`;
}

function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256")
    .update(parts.join("\0"))
    .digest("hex")
    .slice(0, 32);
  return `${prefix}:${digest}`;
}

// The ids below are opaque, and no reader takes meaning from them. They keep
// the values that earlier releases wrote, so a retry of a spawn or message
// from before a deploy finds its child and its message.
const ID_PREFIX = "agent-invocation";

function taskKey(parentThreadId: string, idempotencyKey: string) {
  return stableId(ID_PREFIX, parentThreadId, idempotencyKey);
}

/**
 * Return the stable child identity for one spawn, with a name or without.
 * The spawn's idempotency key names it, so a replay finds the same child.
 */
export function getSpawnedChildThreadId(
  parentThreadId: string,
  idempotencyKey: string,
): string {
  return stableId("agent", taskKey(parentThreadId, idempotencyKey));
}

/** Return the mailbox identity of one parent message. */
export function getParentMessageId(
  parentThreadId: string,
  idempotencyKey: string,
): string {
  return `${ID_PREFIX}:${taskKey(parentThreadId, idempotencyKey)}:input`;
}

/** Return the parent mailbox identity of one message from a child agent. */
export function getAgentMessageId(
  childThreadId: string,
  messageKey: string,
): string {
  return `${ID_PREFIX}:${childThreadId}:message:${messageKey}`;
}

const REPLY_MESSAGE_PREFIX = "agent-reply:";

/** Return the parent mailbox identity of one child agent Turn's result. */
export function getAgentReplyMessageId(
  childThreadId: string,
  messageKey: string,
): string {
  return `${REPLY_MESSAGE_PREFIX}${childThreadId}:${messageKey}`;
}

// The key of the `stopped` result that a person's stop of a child agent
// sends. It is opaque: readers tell this result by its stored status.
const PERSON_STOP_TURN_PREFIX = "stopped:";

/** Return the Turn id that keys the `stopped` result of one person's stop. */
export function getPersonStopTurnId(stoppedAtMs: number): string {
  return `${PERSON_STOP_TURN_PREFIX}${stoppedAtMs}`;
}
