// Insert ARG as the first argument of the calls that tsc reports.
// Usage: node addarg.cjs <tsc.log> <arg> [file-filter]
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const [log, arg, filter] = process.argv.slice(2);
const errs = fs.readFileSync(log, "utf8").split("\n").map((l) => l.match(/^(.+?)\((\d+),(\d+)\): error (TS2554|TS2345)/)).filter(Boolean)
  .filter((m) => !filter || m[1].includes(filter));
const byFile = new Map();
for (const m of errs) { if (!byFile.has(m[1])) byFile.set(m[1], []); byFile.get(m[1]).push({ line: +m[2], col: +m[3], code: m[4] }); }
for (const [file, list] of byFile) {
  let src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const inserts = new Set();
  for (const e of list) {
    const pos = sf.getPositionOfLineAndCharacter(e.line - 1, e.col - 1);
    let n = (function find(node) { for (const c of node.getChildren(sf)) if (c.getStart(sf) <= pos && pos < c.end) return find(c) || c; return null; })(sf);
    while (n && !ts.isCallExpression(n)) n = n.parent;
    if (e.code === "TS2345") { // position is an argument; its call is the parent
      // n is the innermost call containing pos; ensure pos is at its first argument
    }
    if (!n) { console.log("no call", file, e.line, e.col); continue; }
    const at = n.arguments.length ? n.arguments[0].getStart(sf) : n.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.CloseParenToken).getStart(sf);
    inserts.add(JSON.stringify([at, n.arguments.length ? `${arg}, ` : arg]));
  }
  const ins = [...inserts].map((s) => JSON.parse(s)).sort((a, b) => b[0] - a[0]);
  for (const [at, text] of ins) src = src.slice(0, at) + text + src.slice(at);
  fs.writeFileSync(file, src);
  console.log(file, ins.length);
}
