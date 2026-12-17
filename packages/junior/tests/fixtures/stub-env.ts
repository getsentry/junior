import { vi } from "vitest";

export function resetTestEnv(
  env: Record<string, string | undefined> = {},
): void {
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}
