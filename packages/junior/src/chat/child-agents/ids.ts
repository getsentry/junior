import { createHash } from "node:crypto";

const LOCK_PREFIX = "junior:child_agents";

export function getChildAgentLockName(parentConversationId: string): string {
  return `${LOCK_PREFIX}:${parentConversationId}`;
}

function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256")
    .update(parts.join("\0"))
    .digest("hex")
    .slice(0, 32);
  return `${prefix}:${digest}`;
}

const ID_PREFIX = "agent-invocation";

function taskKey(parentConversationId: string, idempotencyKey: string) {
  return stableId(ID_PREFIX, parentConversationId, idempotencyKey);
}

export function getSpawnedChildThreadId(
  parentConversationId: string,
  idempotencyKey: string,
): string {
  return stableId("agent", taskKey(parentConversationId, idempotencyKey));
}

export function getParentMessageId(
  parentConversationId: string,
  idempotencyKey: string,
): string {
  return `${ID_PREFIX}:${taskKey(parentConversationId, idempotencyKey)}:input`;
}

export function getAgentMessageId(
  childConversationId: string,
  messageKey: string,
): string {
  return `${ID_PREFIX}:${childConversationId}:message:${messageKey}`;
}

const REPLY_MESSAGE_PREFIX = "agent-reply:";

export function getAgentReplyMessageId(
  childConversationId: string,
  messageKey: string,
): string {
  return `${REPLY_MESSAGE_PREFIX}${childConversationId}:${messageKey}`;
}

const PERSON_STOP_TURN_PREFIX = "stopped:";

export function getPersonStopTurnId(stoppedAtMs: number): string {
  return `${PERSON_STOP_TURN_PREFIX}${stoppedAtMs}`;
}
