/**
 * The Turn engine that the evals run on: `JUNIOR_TURN_ENGINE`, with a
 * deployment's default. A case expects each engine's side where the engines
 * differ by decision, as the parity behavior records.
 */
import { readTurnEngineEnv, turnEngineFields } from "@/config/turn-engine";

/** The Turn engine of this eval run. */
export const evalTurnEngine = turnEngineFields.turnEngine.parse(
  readTurnEngineEnv(process.env).turnEngine,
);
