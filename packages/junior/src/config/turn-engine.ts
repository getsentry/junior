import * as z from "zod";
import { toOptionalTrimmed } from "@/chat/optional-string";
import type { Env } from "@/config/fields";

export const turnEngineFields = {
  turnEngine: z.enum(["main", "core"]).default("core"),
};

export const turnEngineEnvNames: Record<string, string> = {
  turnEngine: "JUNIOR_TURN_ENGINE",
};

function parseTurnEngine(
  rawValue: string | undefined,
): "main" | "core" | undefined {
  const value = toOptionalTrimmed(rawValue);
  switch (value) {
    case undefined:
    case "main":
    case "core":
      return value;
    default:
      throw new Error("JUNIOR_TURN_ENGINE must be main or core");
  }
}

export function readTurnEngineEnv(env: Env) {
  return { turnEngine: parseTurnEngine(env["JUNIOR_TURN_ENGINE"]) };
}
