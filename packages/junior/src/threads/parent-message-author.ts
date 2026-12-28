const PARENT_MESSAGE_AUTHOR_PREFIX = "parent-agent:";

export function parentMessageAuthorId(parentThreadId: string): string {
  return `${PARENT_MESSAGE_AUTHOR_PREFIX}${parentThreadId}`;
}

export function isParentMessageAuthor(
  author: { userId?: unknown } | undefined,
): boolean {
  return (
    typeof author?.userId === "string" &&
    author.userId.startsWith(PARENT_MESSAGE_AUTHOR_PREFIX)
  );
}
