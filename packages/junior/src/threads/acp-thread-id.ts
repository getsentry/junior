export const ACP_THREAD_PREFIX = "local:acp:";

export function isAcpThreadId(threadId: string): boolean {
  return threadId.startsWith(ACP_THREAD_PREFIX);
}
