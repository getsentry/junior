import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const SRC = "packages/junior/src";
const BASELINE_PATH = "scripts/core-import-closure-baseline.json";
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

const IMPORTS_RULE = JSON.stringify({
  id: "core-import-closure-imports",
  language: "TypeScript",
  severity: "hint",
  rule: {
    any: [
      {
        kind: "string",
        inside: {
          any: [{ kind: "import_statement" }, { kind: "export_statement" }],
        },
      },
      {
        kind: "string",
        inside: { kind: "arguments", inside: { pattern: "import($$$)" } },
      },
    ],
  },
});

const execFileAsync = promisify(execFile);

export function resolveImport(from, specifier, exists) {
  let target;
  if (specifier.startsWith("@/")) target = specifier.slice(2);
  else if (specifier.startsWith(".")) {
    target = path.posix.normalize(
      path.posix.join(path.posix.dirname(from), specifier),
    );
  } else return undefined;
  return [`${target}.ts`, `${target}/index.ts`, target].find(exists);
}

export function findCrossings(imports) {
  const matches = (file, patterns) => patterns.some((p) => p.test(file));
  const crossings = new Set();
  const seen = new Set();
  const queue = [...imports.keys()].filter((file) => CORE.test(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const target of imports.get(file) ?? []) {
      if (matches(target, WALKED)) queue.push(target);
      else if (!CORE.test(file) && !matches(target, LEAVES)) {
        crossings.add(`${SRC}/${file} -> ${SRC}/${target}`);
      }
    }
  }
  return [...crossings].sort();
}

export function checkCrossings(crossings, baseline) {
  const allowed = new Set(baseline);
  const found = new Set(crossings);
  return [
    ...crossings
      .filter((crossing) => !allowed.has(crossing))
      .map(
        (crossing) =>
          `${crossing}: a module that core imports imports host code. Take what core needs through EngineContext or a core interface, or move the shared code out of the host. Do not add entries to ${BASELINE_PATH}.`,
      ),
    ...baseline
      .filter((crossing) => !found.has(crossing))
      .map(
        (crossing) =>
          `${crossing}: no longer found. Remove the entry from ${BASELINE_PATH}.`,
      ),
  ];
}

async function readImports(root) {
  const { stdout } = await execFileAsync(
    "ast-grep",
    ["scan", "--inline-rules", IMPORTS_RULE, "--json=stream", SRC],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 },
  );
  const exists = (file) =>
    file.endsWith(".ts") && fs.existsSync(path.join(root, SRC, file));
  const imports = new Map();
  for (const line of stdout.split("\n").filter(Boolean)) {
    const { file, text } = JSON.parse(line);
    const from = path.posix.relative(SRC, file.split(path.sep).join("/"));
    const target = resolveImport(from, text.slice(1, -1), exists);
    if (!target) continue;
    imports.set(from, [...(imports.get(from) ?? []), target]);
  }
  return imports;
}

export async function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  return checkCrossings(findCrossings(await readImports(root)), baseline);
}
