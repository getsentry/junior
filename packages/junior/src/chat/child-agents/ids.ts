import { createHash } from "node:crypto";

const LOCK_PREFIX = "junior:child_agents";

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

const ID_PREFIX = "agent-invocation";

function taskKey(parentThreadId: string, idempotencyKey: string) {
  return stableId(ID_PREFIX, parentThreadId, idempotencyKey);
}

export function getSpawnedChildThreadId(
  parentThreadId: string,
  idempotencyKey: string,
): string {
  return stableId("agent", taskKey(parentThreadId, idempotencyKey));
}

export function getParentMessageId(
  parentThreadId: string,
  idempotencyKey: string,
): string {
  return `${ID_PREFIX}:${taskKey(parentThreadId, idempotencyKey)}:input`;
}

export function getAgentMessageId(
  childThreadId: string,
  messageKey: string,
): string {
  return `${ID_PREFIX}:${childThreadId}:message:${messageKey}`;
}

const REPLY_MESSAGE_PREFIX = "agent-reply:";

export function getAgentReplyMessageId(
  childThreadId: string,
  messageKey: string,
): string {
  return `${REPLY_MESSAGE_PREFIX}${childThreadId}:${messageKey}`;
}

const PERSON_STOP_TURN_PREFIX = "stopped:";

export function getPersonStopTurnId(stoppedAtMs: number): string {
  return `${PERSON_STOP_TURN_PREFIX}${stoppedAtMs}`;
}
