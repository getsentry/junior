// Main's history reader throws on an event type it does not know, so each
// host event type that core writes must be in the list that it skips.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CORE_HOST_EVENT_TYPES,
  INPUT_READ_EVENT_TYPE,
  STEP_FACT_EVENT_TYPE,
} from "@/core/history/host-event-types";

const CORE_DIR = path.resolve(import.meta.dirname, "../../../../src/core");
const CONSTANTS: Record<string, string> = {
  INPUT_READ_EVENT_TYPE,
  STEP_FACT_EVENT_TYPE,
};

// The `type` of each object literal that a core file builds as a HostEvent:
// a `type` with a `schemaVersion` after it, in a file that names HostEvent.
const HOST_EVENT_TYPE =
  /\btype:\s*([A-Z][A-Z0-9_]*|"[^"]*")\s*,\s*schemaVersion:/g;

function writtenTypes(): string[] {
  return fs
    .readdirSync(CORE_DIR, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => {
      const source = fs.readFileSync(path.join(CORE_DIR, file), "utf8");
      if (!/\bHostEvent\b/.test(source)) return [];
      return [...source.matchAll(HOST_EVENT_TYPE)].map((match) => {
        const written = match[1]!;
        if (written.startsWith('"')) return String(JSON.parse(written));
        return CONSTANTS[written] ?? `${file}: ${written}`;
      });
    });
}

describe("CORE_HOST_EVENT_TYPES", () => {
  it("lists every host event type that core writes", () => {
    expect([...new Set(writtenTypes())].sort()).toEqual(
      [...CORE_HOST_EVENT_TYPES].sort(),
    );
  });
});
