export function timeoutArgs(timeoutMs: number | undefined): string[] {
  if (!timeoutMs || timeoutMs <= 0) return [];
  return ["timeout", "-k", "5", `${Math.ceil(timeoutMs / 1000)}s`];
}
