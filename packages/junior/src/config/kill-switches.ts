import * as z from "zod";
import { toOptionalTrimmed } from "@/chat/optional-string";
import type { Env } from "@/config/fields";

export const killSwitchFields = {
  cacheWarmingEnabled: z.boolean().default(true),
  idleCompactionEnabled: z.boolean().default(true),
  conversationWorkEnabled: z.boolean().default(true),
};

export const killSwitchEnvNames: Record<string, string> = {
  cacheWarmingEnabled: "JUNIOR_CACHE_WARMING_ENABLED",
  idleCompactionEnabled: "JUNIOR_IDLE_COMPACTION_ENABLED",
  conversationWorkEnabled: "JUNIOR_CONVERSATION_WORK_ENABLED",
};

function parseKillSwitch(name: string, rawValue: string | undefined): boolean {
  const value = toOptionalTrimmed(rawValue)?.toLowerCase();
  if (value === undefined || value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new Error(`${name} must be true or false`);
}

export function readKillSwitchesEnv(env: Env) {
  return {
    cacheWarmingEnabled: parseKillSwitch(
      "JUNIOR_CACHE_WARMING_ENABLED",
      env["JUNIOR_CACHE_WARMING_ENABLED"],
    ),
    idleCompactionEnabled: parseKillSwitch(
      "JUNIOR_IDLE_COMPACTION_ENABLED",
      env["JUNIOR_IDLE_COMPACTION_ENABLED"],
    ),
    conversationWorkEnabled: parseKillSwitch(
      "JUNIOR_CONVERSATION_WORK_ENABLED",
      env["JUNIOR_CONVERSATION_WORK_ENABLED"],
    ),
  };
}
