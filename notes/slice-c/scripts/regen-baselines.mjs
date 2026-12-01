// Recount every ast-grep rule baseline (`ignores` + `metadata.baseline`) from
// a scan of the current tree, for rebase conflicts in the baseline files.
// Keeps the entry order, drops files with no finding, appends new files, and
// dedupes entries that a "take both sides" conflict resolution doubled.
// Usage (repo root): node regen-baselines.mjs [rule-file...]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseAllDocuments } from "yaml";

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync("ast-grep/rules").filter((f) => f.endsWith(".yml")).map((f) => `ast-grep/rules/${f}`);
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const docs = parseAllDocuments(text);
  if (docs.length !== 1) continue;
  const { ignores, metadata, ...rule } = docs[0].toJS();
  if (!metadata?.baseline) continue;
  const roots = [...new Set((rule.files ?? ["."]).map((g) => g.split("/").filter((p, i, a) => !/[*?[{]/.test(p) && a.slice(0, i).every((q) => !/[*?[{]/.test(q))).slice(0, -1).join("/") || "."))];
  const out = execFileSync("ast-grep", ["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "hint" }), "--json=stream", ...roots], { maxBuffer: 1 << 28, encoding: "utf8" });
  const counts = new Map();
  for (const line of out.split("\n").filter(Boolean)) {
    const f = JSON.parse(line).file;
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  const order = [...new Set([...(ignores ?? []), ...Object.keys(metadata.baseline), ...[...counts.keys()].sort()])].filter((f) => counts.get(f));
  const lines = text.split("\n");
  const block = (start, item) => {
    const i = lines.findIndex((l) => l === start);
    let j = i + 1;
    while (j < lines.length && (lines[j].startsWith(item) || lines[j].trim() === "")) j++;
    while (j > i + 1 && lines[j - 1].trim() === "") j--;
    return [i, j];
  };
  const [bi, bj] = block("  baseline:", "    ");
  lines.splice(bi + 1, bj - bi - 1, ...order.map((f) => `    ${f}: ${counts.get(f)}`));
  const [ii, ij] = block("ignores:", "  - ");
  lines.splice(ii + 1, ij - ii - 1, ...order.map((f) => `  - ${f}`));
  fs.writeFileSync(file, lines.join("\n"));
  console.log(`${file}: ${order.length} files, ${[...counts.values()].reduce((a, b) => a + b, 0)} findings`);
}
