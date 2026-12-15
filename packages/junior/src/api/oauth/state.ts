import { createHash } from "node:crypto";
import type { StateAdapter } from "chat";
import type * as z from "zod";

/** Shared state operations used by OAuth records. */
export type OAuthState = Pick<
  StateAdapter,
  "delete" | "get" | "set" | "setIfNotExists"
>;

/** Return the SHA-256 hex digest of a secret or unbounded value. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Build one versioned OAuth state key. `mcp` keeps stored grants valid. */
export function oauthStateKey(kind: string, id: string): string {
  return `junior:mcp:v1:${kind}:${id}`;
}

/** Read and parse one OAuth state record. A missing one reads undefined. */
export async function readRecord<T>(
  state: OAuthState,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  const value = await state.get(key);
  return value === null ? undefined : schema.parse(value);
}
