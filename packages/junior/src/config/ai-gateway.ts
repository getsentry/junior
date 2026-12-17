import * as z from "zod";
import type { Env } from "@/config/fields";

export const AI_GATEWAY_API_KEY_ENV = "AI_GATEWAY_API_KEY";

export const aiGatewaySchema = z
  .strictObject({
    apiKey: z.string().optional(),
  })
  .prefault({});

export function readAiGatewayEnv(env: Env) {
  return { apiKey: env[AI_GATEWAY_API_KEY_ENV]?.trim() || undefined };
}
