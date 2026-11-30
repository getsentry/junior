// Classify useConfig/patchConfig call sites in test files.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs"), cp = require("child_process");
const files = cp.execSync("grep -rlE '\\b(useConfig|patchConfig)\\(' tests --include=*.ts", { encoding: "utf8" }).trim().split("\n").filter((f) => !f.startsWith("tests/fixtures/config.ts"));
const out = [];
for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // file-local functions that read getAppContext()
  const readers = new Set();
  const fnName = (n) => (ts.isFunctionDeclaration(n) && n.name ? n.name.text : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) ? n.name.text : null);
  const has = (n, re) => re.test(n.getText(sf));
  const scan = (n) => { const name = fnName(n); if (name && has(n, /getAppContext\(\)/)) readers.add(name); ts.forEachChild(n, scan); };
  scan(sf);
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^(useConfig|patchConfig)$/.test(n.expression.text)) {
      let p = n.parent, where = "module";
      while (p) {
        if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && /^(it|test|beforeEach|beforeAll|afterEach|describe)$/.test(p.expression.text)) { where = p.expression.text; break; }
        const nm = fnName(p); if (nm) { where = "helper:" + nm; break; }
        p = p.parent;
      }
      let body = p && ts.isCallExpression(p) ? p.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) : p;
      const text = body ? body.getText(sf) : "";
      const after = text.slice(text.indexOf(n.getText(sf)) + n.getText(sf).length);
      const indirect = [...readers].filter((r) => new RegExp("\\b" + r + "\\(").test(after));
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      out.push({ file, line, fn: n.expression.text, where, directAfter: /getAppContext\(\)/.test(after), indirect, nestedBuild: /createApp\(|install\w*AppContext\(/.test(after) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
fs.writeFileSync("/tmp/jr/mig/swaps.json", JSON.stringify(out, null, 1));
const by = {}; for (const o of out) { const k = o.where.startsWith("helper:") ? "helper" : o.where; by[k] = (by[k] || 0) + 1; }
console.log(out.length, files.length, by, "indirect:", out.filter((o) => o.indirect.length).length);
