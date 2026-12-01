// Exported functions in packages/junior/src whose parameters differ between
// MAIN and TOP. Writes /tmp/jr/sigdiff.json as [file, name, before, after]
// rows, the input of gen-updating.py. A function counts when its name is
// exported at both refs; a moved function matches by name when it is unique.
// Usage: MAIN=<ref> TOP=<ref> node sigdiff.cjs
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const MAIN = process.env.MAIN ?? "origin/main";
const TOP = process.env.TOP ?? "origin/jr/slice-c-combined";
const git = (...a) => execFileSync("git", a, { cwd: "/vercel/sandbox/repos/junior", encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
// Read "before" at the merge base, so main's own later changes do not count.
const BASE = git("merge-base", MAIN, TOP).trim();
const show = (ref, f) => { try { return git("show", `${ref}:${f}`); } catch { return null; } };
const files = git("diff", "--name-only", "-M", `${MAIN}...${TOP}`, "--", "packages/junior/src")
  .split("\n").filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
// Old names of renamed files, so a function in a moved file still matches.
const renames = git("diff", "--name-status", "-M", `${MAIN}...${TOP}`, "--", "packages/junior/src")
  .split("\n").filter((l) => l.startsWith("R")).map((l) => l.split("\t"));
const oldFiles = new Set(files);
for (const [, from] of renames) oldFiles.add(from);

function exportedParams(file, text) {
  const out = new Map();
  if (!text) return out;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const isExported = (n) => n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const params = (fn) => text.slice(fn.parameters.pos, fn.parameters.end).trim().replace(/,$/, "");
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && isExported(st) && st.body) out.set(st.name.text, params(st));
    if (ts.isVariableStatement(st) && isExported(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (ts.isIdentifier(d.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) out.set(d.name.text, params(init));
      }
    }
  }
  return out;
}

const collect = (ref, list) => {
  const byName = new Map();
  for (const f of list) for (const [name, p] of exportedParams(f, show(ref, f))) {
    (byName.get(name) ?? byName.set(name, []).get(name)).push({ f, p });
  }
  return byName;
};
const before = collect(BASE, oldFiles);
const after = collect(TOP, files);
const rows = [];
for (const [name, defs] of after) {
  const old = before.get(name);
  if (!old) continue;
  for (const { f, p } of defs) {
    const from = renames.find(([, , to]) => to === f)?.[1] ?? f;
    const match = old.find((o) => o.f === from) ?? (old.length === 1 && defs.length === 1 ? old[0] : undefined);
    if (match && match.p.replace(/\s+/g, "") !== p.replace(/\s+/g, "")) rows.push([f, name, match.p, p]);
  }
}
rows.sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
fs.mkdirSync("/tmp/jr", { recursive: true });
fs.writeFileSync("/tmp/jr/sigdiff.json", JSON.stringify(rows, null, 1));
console.log(`sigdiff: ${rows.length} exported functions changed parameters (${MAIN}...${TOP})`);
