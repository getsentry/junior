import assert from "node:assert/strict";
import test from "node:test";
import {
  findLayerCrossings,
  findLayerLoop,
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
    [
      "threads/run.ts",
      ["chat/plugins/hooks.ts", "chat/plugins/core-registrations.ts"],
    ],
  ]);
  assert.deepEqual(findLayerCrossings(imports), [
    "packages/junior/src/threads/run.ts -> packages/junior/src/chat/plugins/core-registrations.ts",
  ]);
});

test("reports AppContext in base code and in Memory", () => {
  const appContext = ["app/context-types.ts"];
  const imports = new Map([
    ["chat/memory/store.ts", appContext],
    ["chat/state/adapter.ts", appContext],
    ["inbox/store.ts", appContext],
    ["threads/store.ts", appContext],
  ]);
  assert.deepEqual(findLayerCrossings(imports), [
    "packages/junior/src/chat/memory/store.ts -> packages/junior/src/app/context-types.ts",
    "packages/junior/src/chat/state/adapter.ts -> packages/junior/src/app/context-types.ts",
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

test("reports the imports of a loop between folders of one layer", () => {
  const imports = new Map([
    ["chat/images/read.ts", ["chat/images/ids.ts", "chat/pi/client.ts"]],
    ["chat/pi/client.ts", ["chat/logging.ts", "threads/store.ts"]],
    ["threads/store.ts", ["chat/pi/client.ts", "db/db.ts"]],
  ]);
  assert.deepEqual(findLayerLoop(imports, "shared services"), [
    "packages/junior/src/chat/pi/client.ts -> packages/junior/src/threads/store.ts",
    "packages/junior/src/threads/store.ts -> packages/junior/src/chat/pi/client.ts",
  ]);
  assert.deepEqual(findLayerLoop(imports, "base"), []);
  imports.set("threads/store.ts", ["db/db.ts"]);
  assert.deepEqual(findLayerLoop(imports, "shared services"), []);
});
