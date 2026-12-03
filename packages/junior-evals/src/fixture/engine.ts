/**
 * The Turn engine that the evals run on. `JUNIOR_TURN_ENGINE` must name it:
 * an eval run has no default engine. A case expects each engine's side where
 * the engines differ by decision, as the parity behavior records.
 */
import { readTurnEngineEnv } from "@/config/turn-engine";

/** The Turn engine of this eval run. Throws when `JUNIOR_TURN_ENGINE` is unset. */
export function evalTurnEngine(): "main" | "core" {
  const { turnEngine } = readTurnEngineEnv(process.env);
  if (!turnEngine) {
    throw new Error(
      "Set JUNIOR_TURN_ENGINE to main or core to run the evals, or use an evals:<suite> script",
    );
  }
  return turnEngine;
}
