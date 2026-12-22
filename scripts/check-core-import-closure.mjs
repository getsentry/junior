import fs from "node:fs";
import path from "node:path";
import {
  checkCrossings,
  findCrossings,
  readImports,
} from "./lib/import-closure.mjs";

const BASELINE_PATH = "scripts/core-import-closure-baseline.json";
const ADVICE =
  "a module that core imports imports host code. Take what core needs through EngineContext or a core interface, or move the shared code out of the host.";
const CORE = /^core\//;
const WALKED = [
  CORE,
  /^conversation-events\//,
  /^usage(-schema)?\.ts$/,
  /^queue\/(contract|sign)\.ts$/,
  /^fan-out\.ts$/,
  /^db\/(?!schema\.ts$)[^/]+\.ts$/,
  /^db\/schema\/(turns|turn-inbox|turn-outbox|conversation-events)\.ts$/,
];
const LEAVES = [/^db\/schema\.ts$/, /^db\/schema\/[^/]+\.ts$/];

export function findCoreCrossings(imports) {
  const matches = (file, patterns) => patterns.some((p) => p.test(file));
  return findCrossings(imports, {
    starts: [...imports.keys()].filter((file) => CORE.test(file)),
    follows: (target) => matches(target, WALKED),
    ignores: (file, target) => CORE.test(file) || matches(target, LEAVES),
  });
}

export async function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  return checkCrossings(findCoreCrossings(await readImports(root)), baseline, {
    advice: ADVICE,
    baselinePath: BASELINE_PATH,
  });
}
