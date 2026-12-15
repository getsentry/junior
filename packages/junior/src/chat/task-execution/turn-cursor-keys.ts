const TURN_CURSOR_PREFIX = "junior:turn_cursor:v2";

export function turnCursorKey(threadId: string, turnId: string): string {
  return `${TURN_CURSOR_PREFIX}:${threadId}:${turnId}`;
}

export function turnCursorIndexKey(threadId: string): string {
  return `${TURN_CURSOR_PREFIX}:conversation:${threadId}:index`;
}

export function turnCursorMutationKey(
  threadId: string,
  turnId: string,
): string {
  return `${TURN_CURSOR_PREFIX}:mutation:${threadId}:${turnId}`;
}
