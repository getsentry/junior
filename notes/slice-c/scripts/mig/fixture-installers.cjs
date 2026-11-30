// node fixture-installers.cjs: names of exported test fixtures that install
// an app context (createApp, installAppContext, patchConfig, ...), found
// through calls between fixture files, with what each returns.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs"); const path = require("path");
const files = require("child_process").execSync("find tests/fixtures tests/msw -name '*.ts'").toString().trim().split("\n");
const base = new Set(["createApp", "installAppContext"]);
const fns = new Map();
for (const f of files) {
  const sf = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (n) => {
    let name, fn;
    if (ts.isFunctionDeclaration(n) && n.name && n.body) { name = n.name.text; fn = n; }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
    if (fn) {
      const calls = new Set();
      const v = (m) => { if (ts.isCallExpression(m)) { let e = m.expression; if (ts.isPropertyAccessExpression(e)) e = e.name; if (ts.isIdentifier(e)) calls.add(e.text); } ts.forEachChild(m, v); };
      v(fn.body);
      fns.set(name, { calls, file: f, ret: fn.type ? fn.type.getText(sf) : "?" });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
const inst = new Set(base);
let grew = true;
while (grew) { grew = false; for (const [n, f] of fns) if (!inst.has(n) && [...f.calls].some((c) => inst.has(c))) { inst.add(n); grew = true; } }
for (const n of [...inst].sort()) if (fns.has(n)) console.log(`${n}\t${fns.get(n).file}\t${fns.get(n).ret}`);
