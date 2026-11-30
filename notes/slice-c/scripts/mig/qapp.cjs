const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const file = process.argv[2];
let src = fs.readFileSync(file, "utf8");
const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const edits = [];
const visit = (n) => {
  if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "it") {
    const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
    if (fn && ts.isBlock(fn.body)) {
      const decl = fn.body.statements.find((st) => ts.isVariableStatement(st) && st.getText(sf).match(/^const q = await slack\(/));
      if (decl) {
        const w = (m) => {
          if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && m.expression.text === "getAppContext" && m.getStart(sf) > decl.end) edits.push([m.getStart(sf), m.end]);
          ts.forEachChild(m, w);
        };
        w(fn.body);
      }
    }
  }
  ts.forEachChild(n, visit);
};
visit(sf);
edits.sort((a, b) => b[0] - a[0]);
for (const [s, e] of edits) src = src.slice(0, s) + "q.app" + src.slice(e);
fs.writeFileSync(file, src);
console.log(edits.length);
