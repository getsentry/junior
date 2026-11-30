// node helperize.cjs <file> <helper>...: the helper takes `app: AppContext`
// first and reads it instead of getAppContext().
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const [file, ...names] = process.argv.slice(2);
const src = fs.readFileSync(file, "utf8");
const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const edits = [];
const visit = (n) => {
  let name, fn;
  if (ts.isFunctionDeclaration(n) && n.name) { name = n.name.text; fn = n; }
  else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
  if (fn && names.includes(name)) {
    const open = fn.parameters.pos;
    edits.push({ pos: open, end: open, text: fn.parameters.length ? "app: AppContext, " : "app: AppContext" });
    const inner = (m) => { if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && /^(getAppContext|testApp)$/.test(m.expression.text) && m.arguments.length === 0) edits.push({ pos: m.getStart(sf), end: m.getEnd(), text: "app" }); ts.forEachChild(m, inner); };
    inner(fn.body);
  }
  ts.forEachChild(n, visit);
};
visit(sf);
edits.sort((a, b) => b.pos - a.pos);
let out = src;
for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
fs.writeFileSync(file, out);
console.log(`${file} edits=${edits.length}`);
