import { readTurnEngineEnv } from "@/config/turn-engine";

export function evalTurnEngine(): "main" | "core" {
  const { turnEngine } = readTurnEngineEnv(process.env);
  if (!turnEngine) {
    throw new Error(
      "Set JUNIOR_TURN_ENGINE to main or core to run the evals, or use an evals:<suite> script",
    );
  }
  return turnEngine;
}
