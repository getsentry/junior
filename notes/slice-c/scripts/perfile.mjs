// Per-entry baseline check: no entry in any ratchet baseline may be higher on REF than on BASE.
// Usage: node /tmp/jr/perfile.mjs <base-ref> <ref>
import { execFileSync } from "node:child_process";
import { parseBaseline } from "/vercel/sandbox/repos/junior/scripts/check-baseline-growth.mjs";
const [base, ref] = process.argv.slice(2);
const git = (...a) => execFileSync("git", a, { cwd: "/vercel/sandbox/repos/junior", encoding: "utf8", maxBuffer: 1 << 28 });
const GROWABLE = new Set(["packages/junior/scripts/tool-error-classification-baseline.txt","scripts/dashboard-bundle-size-baseline.json","scripts/inbox-item-fields-baseline.json"]);
const files = git("ls-tree", "-r", "--name-only", ref).split("\n").filter((f) =>
  /^(scripts|packages\/[^/]+\/scripts)\/[^/]+-baseline\.(json|txt)$|^ast-grep\/rules\/[^/]+-baseline\.yml$/.test(f) && !GROWABLE.has(f));
const show = (r, f) => { try { return git("show", `${r}:${f}`); } catch { return null; } };
let raised = 0, files_checked = 0;
for (const f of files) {
  const a = show(base, f), b = show(ref, f);
  if (!b) continue;
  files_checked++;
  // .txt baselines list one entry per line (path<TAB>rule<TAB>subject);
  // count entries per path and rule, so no file gains an entry.
  const txt = (src) => {
    const m = new Map();
    for (const line of (src ?? "").split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const [path, rule = ""] = line.split("\t");
      const k = `${path}\t${rule}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const ea = f.endsWith(".txt") ? txt(a) : a ? await parseBaseline(f, a) : new Map();
  const eb = f.endsWith(".txt") ? txt(b) : await parseBaseline(f, b);
  for (const [k, v] of eb) {
    if (k === "") continue;
    const before = ea.get(k) ?? 0;
    if (v > before) { raised++; console.log(`RAISED ${f} :: ${k.replace(/\t/g, " / ")} ${before} -> ${v}`); }
  }
}
console.log(`checked ${files_checked} baseline files; ${raised} entries higher on ${ref} than ${base}`);
