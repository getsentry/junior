import fs from "node:fs";
import path from "node:path";
import {
  checkCrossings,
  findCrossings,
  readImports,
  SRC,
} from "./lib/import-closure.mjs";

const BASELINE_PATH = "scripts/core-import-closure-baseline.json";
const ADVICE =
  "a module that core imports imports host code. Take what core needs through EngineContext or a core interface, or move the shared code out of the host.";
const CORE = /^core\//;
const WALKED = [
  CORE,
  /^thread-events\//,
  /^usage\.ts$/,
  /^usage-schema\.ts$/,
  /^queue\/contract\.ts$/,
  /^queue\/sign\.ts$/,
  /^fan-out\.ts$/,
  /^db\/(?!schema\.ts$)[^/]+\.ts$/,
  /^db\/schema\/turns\.ts$/,
  /^db\/schema\/turn-inbox\.ts$/,
  /^db\/schema\/turn-outbox\.ts$/,
  /^db\/schema\/thread-events\.ts$/,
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

export function findStalePatterns(imports) {
  const files = [...imports].flat(2);
  return [...WALKED, ...LEAVES]
    .filter((pattern) => !files.some((file) => pattern.test(file)))
    .map(
      (pattern) =>
        `${pattern}: matches no file in ${SRC}. Update or remove the pattern.`,
    );
}

export async function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  const imports = await readImports(root);
  return [
    ...findStalePatterns(imports),
    ...checkCrossings(findCoreCrossings(imports), baseline, {
      advice: ADVICE,
      baselinePath: BASELINE_PATH,
    }),
  ];
}
