import { createHash } from "node:crypto";
import * as z from "zod";
import { credentialSchema } from "./connection";

export const ACP_LOOPBACK_METHOD = "_junior/acp/complete";
export const ACP_LOOPBACK_META = "junior.dev/loopback";
export const ACP_CALLBACK_PATH = "/acp/callback";
export const ACP_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;

export const acpLoopbackSchema = z.strictObject({
  port: z.number().int().min(1024).max(65535),
  state: credentialSchema,
  challenge: credentialSchema,
});
export type AcpLoopback = z.output<typeof acpLoopbackSchema>;

export const acpExchangeSchema = z.strictObject({
  code: credentialSchema,
  verifier: credentialSchema,
  transactionId: z.string().uuid(),
});
export type AcpExchange = z.output<typeof acpExchangeSchema>;

export function acpChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function acpCallbackUrl(port: number): URL {
  return new URL(`http://127.0.0.1:${port}${ACP_CALLBACK_PATH}`);
}
