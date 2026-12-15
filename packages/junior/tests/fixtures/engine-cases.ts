import type { TestOptions } from "vitest";
import type { Engine } from "./engine";

export function coreGap(engine: Engine): TestOptions {
  return { fails: engine === "core" };
}

export function mainRace(engine: Engine): TestOptions {
  return { skip: engine === "main" };
}
