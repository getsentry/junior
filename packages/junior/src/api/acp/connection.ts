import { createHash, randomBytes } from "node:crypto";
import * as z from "zod";

export const ACP_CONNECTION_COOKIE = "junior_acp_connection";
export const ACP_REFRESH_COOKIE = "junior_acp_refresh";
export const ACP_REFRESH_METHOD = "_junior/acp/refresh";
export const ACP_REFRESH_META = "junior.dev/refresh";
export const ACP_ACCESS_MS = 60 * 60 * 1000;
export const ACP_DEFAULT_ACCESS_MS = 24 * 60 * 60 * 1000;
export const ACP_REFRESH_IDLE_DAYS = 30;
export const ACP_REFRESH_IDLE_MS = ACP_REFRESH_IDLE_DAYS * 24 * 60 * 60 * 1000;
export const credentialHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const credentialSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function credentialHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function newCredential(): string {
  return randomBytes(32).toString("base64url");
}
