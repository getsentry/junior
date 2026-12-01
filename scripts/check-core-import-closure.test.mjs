import assert from "node:assert/strict";
import test from "node:test";
import {
  checkCrossings,
  findCrossings,
  resolveImport,
} from "./check-core-import-closure.mjs";

test("reports host code that core reaches through a shared module", () => {
  const imports = new Map([
    ["core/turn/state.ts", ["conversation-events/store.ts", "chat/logging.ts"]],
    ["conversation-events/store.ts", ["db/db.ts", "chat/detail.ts"]],
    ["db/db.ts", ["db/schema/turns.ts"]],
    ["db/schema/turns.ts", ["db/schema/conversations.ts", "chat/history.ts"]],
    ["db/schema/conversations.ts", ["chat/actor.ts"]],
    ["chat/logging.ts", ["chat/config.ts"]],
  ]);
  assert.deepEqual(findCrossings(imports), [
    "packages/junior/src/conversation-events/store.ts -> packages/junior/src/chat/detail.ts",
    "packages/junior/src/db/schema/turns.ts -> packages/junior/src/chat/history.ts",
  ]);
});

test("fails on a new crossing and on a stale entry", () => {
  const [added, stale, ...rest] = checkCrossings(["a -> b"], ["c -> d"]);
  assert.deepEqual(rest, []);
  assert.match(added, /^a -> b: .*Do not add entries/);
  assert.match(stale, /^c -> d: no longer found/);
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
