import assert from "node:assert/strict";
import test from "node:test";
import {
  findLayerCrossings,
  findUnplacedFolders,
} from "./check-import-layers.mjs";

test("reports an import of a higher layer or another feature", () => {
  const imports = new Map([
    ["core/turn/state.ts", ["db/db.ts", "threads/store.ts"]],
    ["threads/store.ts", ["core/turn/state.ts", "inbox/store.ts"]],
    ["chat/logging.ts", ["chat/slack/client.ts"]],
    ["inbox/store.ts", ["inbox/access.ts", "chat/todos/store.ts"]],
    ["chat/slack/client.ts", ["inbox/store.ts", "app/context.ts"]],
  ]);
  assert.deepEqual(findLayerCrossings(imports), [
    "packages/junior/src/chat/logging.ts -> packages/junior/src/chat/slack/client.ts",
    "packages/junior/src/core/turn/state.ts -> packages/junior/src/threads/store.ts",
    "packages/junior/src/inbox/store.ts -> packages/junior/src/chat/todos/store.ts",
    "packages/junior/src/threads/store.ts -> packages/junior/src/inbox/store.ts",
  ]);
});

test("uses the layer of a file before the layer of its folder", () => {
  const imports = new Map([
    ["inbox/operations.ts", ["api/operation.ts", "api/thread.ts"]],
  ]);
  assert.deepEqual(findLayerCrossings(imports), [
    "packages/junior/src/inbox/operations.ts -> packages/junior/src/api/thread.ts",
  ]);
});

test("reports a folder that has no layer", () => {
  assert.deepEqual(
    findUnplacedFolders([
      "usage.ts",
      "chat/logging.ts",
      "chat/memory/store.ts",
      "chat/polls/store.ts",
      "chat/polls/tools/create.ts",
      "polls/store.ts",
    ]),
    ["chat/polls", "polls"],
  );
});
