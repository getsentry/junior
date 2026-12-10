import assert from "node:assert/strict";
import test from "node:test";
import {
  checkReads,
  findWebhookReads,
  functionName,
  relativeImports,
} from "./check-github-webhook-reads.mjs";

const SRC = "packages/junior-github/src";
const HANDLER = `${SRC}/webhooks/handler.ts`;
const PLUGIN = `${SRC}/plugin.ts`;
const REQUESTS = `${SRC}/webhooks/installation-requests.ts`;
const TASK = `${SRC}/webhooks/some-task.ts`;

/** A route with one reader, one from the plugin, and a task it skips. */
function model() {
  const functions = [
    { file: HANDLER, name: "createGitHubWebhookRoute", start: 0, end: 100 },
    { file: HANDLER, name: "readInline", start: 200, end: 300 },
    { file: REQUESTS, name: "loadThing", start: 0, end: 50 },
    { file: TASK, name: "runTask", start: 0, end: 50 },
  ];
  const identifiers = [
    { file: HANDLER, text: "readInline", start: 10 },
    { file: HANDLER, text: "githubRequest", start: 210 },
    { file: PLUGIN, text: "loadThing", start: 5 },
    { file: REQUESTS, text: "githubRequest", start: 10 },
    // Nothing on the route reaches the task.
    { file: TASK, text: "githubRequest", start: 10 },
  ];
  const properties = [{ file: HANDLER, text: "loadThing", start: 20 }];
  const imports = new Map([
    [PLUGIN, new Map([["loadThing", { file: REQUESTS, name: "loadThing" }]])],
  ]);
  const routeProps = new Map([
    ["loadThing", { file: PLUGIN, name: "args.loadThing", start: 0, end: 30 }],
  ]);
  return { functions, identifiers, imports, properties, routeProps };
}

test("finds the reads that the route reaches, and only those", () => {
  assert.deepEqual(findWebhookReads(model()), [
    "args.loadThing > loadThing",
    "readInline > readInline",
  ]);
});

test("fails on a planted inline read", () => {
  const planted = model();
  planted.identifiers.push({ file: HANDLER, text: "runTask", start: 30 });
  planted.imports.set(
    HANDLER,
    new Map([["runTask", { file: TASK, name: "runTask" }]]),
  );
  const reads = findWebhookReads(planted);
  assert.deepEqual(reads, [
    "args.loadThing > loadThing",
    "readInline > readInline",
    "runTask > runTask",
  ]);
  const [problem, ...rest] = checkReads(
    reads,
    { "args.loadThing > loadThing": "why", "readInline > readInline": "why" },
    [],
  );
  assert.deepEqual(rest, []);
  assert.match(problem, /^runTask > runTask: the GitHub webhook reads GitHub/);
});

test("fails on a stale immediate read and a stale baseline entry", () => {
  const problems = checkReads(["a > b"], { "a > b": "why", "c > d": "why" }, [
    "e > f",
  ]);
  assert.deepEqual(problems, [
    "c > d: no longer found. Remove the entry from IMMEDIATE or scripts/github-webhook-reads-baseline.json.",
    "e > f: no longer found. Remove the entry from IMMEDIATE or scripts/github-webhook-reads-baseline.json.",
  ]);
});

test("names declarations and resolves relative imports", () => {
  assert.equal(functionName("async function loadThing(a) {}"), "loadThing");
  assert.equal(functionName("readInline = async () => 1"), "readInline");
  const imports = relativeImports(
    HANDLER,
    'import { a, type B, c as d } from "./x.js";\nimport { e } from "zod";',
  );
  assert.deepEqual(Object.fromEntries(imports), {
    B: { file: `${SRC}/webhooks/x.ts`, name: "B" },
    a: { file: `${SRC}/webhooks/x.ts`, name: "a" },
    d: { file: `${SRC}/webhooks/x.ts`, name: "c" },
  });
});
