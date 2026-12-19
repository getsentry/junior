import { createHash } from "node:crypto";
import * as z from "zod";

export const ACP_LOOPBACK_METHOD = "_junior/acp/complete";
export const ACP_LOOPBACK_META = "junior.dev/loopback";
export const ACP_DEVICE_CODE_META = "junior.dev/device-code";
export const ACP_CALLBACK_PATH = "/acp/callback";
export const ACP_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;

const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const acpLoopbackSchema = z.strictObject({
  port: z.number().int().min(1024).max(65535),
  state: secret,
  challenge: secret,
});
export type AcpLoopback = z.output<typeof acpLoopbackSchema>;

export const acpExchangeSchema = z.strictObject({
  code: secret,
  verifier: secret,
  transactionId: z.string().uuid(),
});
export type AcpExchange = z.output<typeof acpExchangeSchema>;

export function acpChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function acpCallbackUrl(port: number): URL {
  return new URL(`http://127.0.0.1:${port}${ACP_CALLBACK_PATH}`);
}
