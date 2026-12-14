/**
 * The `timeout` prefix that ends a sandbox command, and every process in its
 * group, after `timeoutMs`. SIGKILL follows SIGTERM after 5 seconds.
 */
export function timeoutArgs(timeoutMs: number | undefined): string[] {
  if (!timeoutMs || timeoutMs <= 0) return [];
  return ["timeout", "-k", "5", `${Math.ceil(timeoutMs / 1000)}s`];
}
