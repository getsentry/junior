import assert from "node:assert/strict";
import test from "node:test";
import {
  findCoreCrossings,
  findStalePatterns,
} from "./check-core-import-closure.mjs";
import { checkCrossings, resolveImport } from "./lib/import-closure.mjs";

test("reports host code that core reaches through a shared module", () => {
  const imports = new Map([
    ["core/turn/state.ts", ["thread-events/store.ts", "chat/logging.ts"]],
    ["thread-events/store.ts", ["db/db.ts", "chat/detail.ts"]],
    ["db/db.ts", ["db/schema/turns.ts"]],
    ["db/schema/turns.ts", ["db/schema/conversations.ts", "chat/history.ts"]],
    ["db/schema/conversations.ts", ["chat/actor.ts"]],
    ["chat/logging.ts", ["chat/config.ts"]],
  ]);
  assert.deepEqual(findCoreCrossings(imports), [
    "packages/junior/src/db/schema/turns.ts -> packages/junior/src/chat/history.ts",
    "packages/junior/src/thread-events/store.ts -> packages/junior/src/chat/detail.ts",
  ]);
});

test("reports a pattern that matches no file", () => {
  const imports = new Map([
    ["core/turn/state.ts", ["usage.ts", "queue/sign.ts", "fan-out.ts"]],
    ["usage.ts", ["usage-schema.ts"]],
    ["queue/sign.ts", ["queue/contract.ts"]],
    ["db/db.ts", ["db/schema.ts"]],
    [
      "db/schema.ts",
      [
        "db/schema/turns.ts",
        "db/schema/turn-inbox.ts",
        "db/schema/turn-outbox.ts",
        "db/schema/events.ts",
      ],
    ],
    ["events/store.ts", ["db/db.ts"]],
  ]);
  assert.deepEqual(findStalePatterns(imports), [
    "/^thread-events\\//: matches no file in packages/junior/src. Update or remove the pattern.",
    "/^db\\/schema\\/thread-events\\.ts$/: matches no file in packages/junior/src. Update or remove the pattern.",
  ]);
});

test("fails on a new crossing and on a stale entry", () => {
  assert.deepEqual(
    checkCrossings(["a -> b"], ["c -> d"], {
      advice: "Move it.",
      baselinePath: "list.json",
    }),
    [
      "a -> b: Move it. Do not add entries to list.json.",
      "c -> d: no longer found. Remove the entry from list.json.",
    ],
  );
});

test("resolves alias and relative imports to files, and skips packages", () => {
  const files = new Set(["core/turn/state.ts", "db/schema/index.ts"]);
  const exists = (file) => files.has(file);
  assert.equal(
    resolveImport("core/turn/x.ts", "./state", exists),
    "core/turn/state.ts",
  );
  assert.equal(
    resolveImport("core/x.ts", "@/db/schema", exists),
    "db/schema/index.ts",
  );
  assert.equal(resolveImport("core/x.ts", "drizzle-orm", exists), undefined);
});
