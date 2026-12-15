export function buildDeterministicTurnId(messageId: string): string {
  const sanitized = messageId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `turn_${sanitized}`;
}

export function buildDeterministicAssistantMessageId(turnId: string): string {
  return `${turnId}:assistant:1`;
}
