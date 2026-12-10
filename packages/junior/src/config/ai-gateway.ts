// The AI Gateway group: the API key that model calls send when Vercel OIDC is
// unavailable.
import * as z from "zod";
import type { Env } from "@/config/fields";

/** The env var of the AI Gateway API key. */
export const AI_GATEWAY_API_KEY_ENV = "AI_GATEWAY_API_KEY";

/** AI Gateway settings. */
export const aiGatewaySchema = z
  .strictObject({
    /** API key for local, CI, and non-Vercel hosts. Vercel OIDC wins. */
    apiKey: z.string().optional(),
  })
  .prefault({});

/** Read the AI Gateway group from env. */
export function readAiGatewayEnv(env: Env) {
  return { apiKey: env[AI_GATEWAY_API_KEY_ENV]?.trim() || undefined };
}
