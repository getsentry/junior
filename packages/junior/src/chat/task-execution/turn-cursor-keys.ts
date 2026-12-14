const TURN_CURSOR_PREFIX = "junior:turn_cursor:v2";

export function turnCursorKey(conversationId: string, turnId: string): string {
  return `${TURN_CURSOR_PREFIX}:${conversationId}:${turnId}`;
}

export function turnCursorIndexKey(conversationId: string): string {
  return `${TURN_CURSOR_PREFIX}:conversation:${conversationId}:index`;
}

export function turnCursorMutationKey(
  conversationId: string,
  turnId: string,
): string {
  return `${TURN_CURSOR_PREFIX}:mutation:${conversationId}:${turnId}`;
}
