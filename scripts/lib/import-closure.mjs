import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

export const SRC = "packages/junior/src";
const TYPE_ONLY = "^(import|export) type ([*{]|\\w+ from)";

const execFileAsync = promisify(execFile);

function importsRule(skipTypeOnly) {
  return JSON.stringify({
    id: "import-closure",
    language: "TypeScript",
    severity: "hint",
    rule: {
      any: [
        {
          kind: "string",
          inside: {
            any: [{ kind: "import_statement" }, { kind: "export_statement" }],
            ...(skipTypeOnly && { not: { regex: TYPE_ONLY } }),
          },
        },
        {
          kind: "string",
          inside: { kind: "arguments", inside: { pattern: "import($$$)" } },
        },
      ],
    },
  });
}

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

export async function readImports(root, { skipTypeOnly = false } = {}) {
  const { stdout } = await execFileAsync(
    "ast-grep",
    ["scan", "--inline-rules", importsRule(skipTypeOnly), "--json=stream", SRC],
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

export function findCrossings(
  imports,
  { starts, follows, ignores = () => false },
) {
  const crossings = new Set();
  const seen = new Set();
  const queue = [...starts];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const target of imports.get(file) ?? []) {
      if (follows(target)) queue.push(target);
      else if (!ignores(file, target)) {
        crossings.add(`${SRC}/${file} -> ${SRC}/${target}`);
      }
    }
  }
  return [...crossings].sort();
}

export function checkCrossings(crossings, baseline, { advice, baselinePath }) {
  const allowed = new Set(baseline);
  const found = new Set(crossings);
  return [
    ...crossings
      .filter((crossing) => !allowed.has(crossing))
      .map(
        (crossing) =>
          `${crossing}: ${advice} Do not add entries to ${baselinePath}.`,
      ),
    ...baseline
      .filter((crossing) => !found.has(crossing))
      .map(
        (crossing) =>
          `${crossing}: no longer found. Remove the entry from ${baselinePath}.`,
      ),
  ];
}
