export const RESERVED_SANDBOX_DIRECTORIES = new Set([
  ".junior",
  "data",
  "skills",
]);

export function isReservedSandboxDirectory(path: string): boolean {
  return RESERVED_SANDBOX_DIRECTORIES.has(path.toLowerCase());
}
