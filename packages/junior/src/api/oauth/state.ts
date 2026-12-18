import { createHash } from "node:crypto";
import type { StateAdapter } from "chat";
import type * as z from "zod";

export type OAuthState = Pick<
  StateAdapter,
  "delete" | "get" | "set" | "setIfNotExists"
>;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function oauthStateKey(kind: string, id: string): string {
  return `junior:mcp:v1:${kind}:${id}`;
}

export async function readRecord<T>(
  state: OAuthState,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  const value = await state.get(key);
  return value === null ? undefined : schema.parse(value);
}
