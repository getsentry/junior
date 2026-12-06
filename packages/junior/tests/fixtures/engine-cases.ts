// Test options that mark how a parity case's run on one engine is expected
// to end.
import type { TestOptions } from "vitest";
import type { Engine } from "./engine";

/**
 * Test options for a test of a known core gap: the core run must fail. When
 * core closes the gap, that run fails, so the marker must go.
 */
export function coreGap(engine: Engine): TestOptions {
  return { fails: engine === "core" };
}

/**
 * Test options for a test that main fails at times through a known race that
 * cutover removes: main's run is skipped, and core's run stays required.
 */
export function mainRace(engine: Engine): TestOptions {
  return { skip: engine === "main" };
}
