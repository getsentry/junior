import * as z from "zod";
import { toOptionalTrimmed } from "@/config/optional-string";
import type { Env } from "@/config/fields";

export const stateSchema = z
  .strictObject({
    adapter: z.enum(["memory", "redis"]).default("redis"),
    keyPrefix: z.string().optional(),
    redisUrl: z.string().optional(),
  })
  .prefault({});

export const stateEnvNames: Record<string, string> = {
  "state.adapter": "JUNIOR_STATE_ADAPTER",
  "state.keyPrefix": "JUNIOR_STATE_KEY_PREFIX",
  "state.redisUrl": "REDIS_URL",
};

export function readStateEnv(env: Env): z.input<typeof stateSchema> {
  return {
    adapter:
      env["JUNIOR_STATE_ADAPTER"]?.trim().toLowerCase() === "memory"
        ? "memory"
        : undefined,
    keyPrefix: toOptionalTrimmed(env["JUNIOR_STATE_KEY_PREFIX"]),
    redisUrl: toOptionalTrimmed(env["REDIS_URL"]),
  };
}
