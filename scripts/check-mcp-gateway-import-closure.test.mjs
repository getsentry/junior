import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findGatewayCrossings } from "./check-mcp-gateway-import-closure.mjs";
import { readImports, SRC } from "./lib/import-closure.mjs";

test("reports the harness code that the gateway reaches, not what that code imports", () => {
  const imports = new Map([
    ["mcp-gateway/route.ts", ["chat/mcp/client.ts", "threads/store.ts"]],
    ["chat/mcp/client.ts", ["chat/slack/ids.ts", "chat/slack-links.ts"]],
    ["chat/slack/ids.ts", ["chat/runtime/run.ts"]],
    ["automations/run.ts", ["core/turn/run.ts"]],
  ]);
  assert.deepEqual(findGatewayCrossings(imports), [
    `${SRC}/chat/mcp/client.ts -> ${SRC}/chat/slack/ids.ts`,
    `${SRC}/mcp-gateway/route.ts -> ${SRC}/threads/store.ts`,
  ]);
});

test("skips only the imports that load no file", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-closure-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const source = [
    'import type { A } from "@/a";',
    'import type B from "./b";',
    'import type * as C from "./c";',
    'export type { D } from "./d";',
    'export type * from "./e";',
    'import { type F } from "./f";',
    'import "./g";',
    'export { h } from "./h";',
    'export const i = () => import("./i");',
  ].join("\n");
  fs.mkdirSync(path.join(root, SRC), { recursive: true });
  fs.writeFileSync(path.join(root, SRC, "from.ts"), source);
  for (const name of "abcdefghi") {
    fs.writeFileSync(path.join(root, SRC, `${name}.ts`), "");
  }

  const imports = await readImports(root, { skipTypeOnly: true });
  assert.deepEqual(imports.get("from.ts"), ["f.ts", "g.ts", "h.ts", "i.ts"]);
  assert.equal((await readImports(root)).get("from.ts").length, 9);
});
