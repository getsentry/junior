// Bind the installed context once per test where the test cannot change it.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const BAD = /createApp|createGitHubApp|patchConfig|useConfig|install\w*AppContext|App\(|Runtime\(|resetModules/;
for (const file of process.argv.slice(2)) {
  let src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "it") {
      const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
      if (fn && ts.isBlock(fn.body)) {
        const text = fn.body.getText(sf);
        const calls = []; let declaresApp = false;
        const w = (m) => {
          if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && m.expression.text === "getAppContext" && m.arguments.length === 0) calls.push(m);
          if ((ts.isVariableDeclaration(m) || ts.isParameter(m) || ts.isBindingElement(m)) && ts.isIdentifier(m.name) && m.name.text === "app") declaresApp = true;
          if (ts.isShorthandPropertyAssignment(m) && m.name.text === "app") declaresApp = true;
          ts.forEachChild(m, w);
        };
        w(fn.body);
        if (calls.length >= 2 && !declaresApp && !BAD.test(text) && !/\bapp\b/.test(text)) {
          const first = fn.body.statements[0];
          const indent = " ".repeat(sf.getLineAndCharacterOfPosition(first.getStart(sf)).character);
          edits.push([first.getStart(sf), first.getStart(sf), `const app = getAppContext();\n${indent}`]);
          for (const c of calls) edits.push([c.getStart(sf), c.end, "app"]);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  edits.sort((a, b) => b[0] - a[0]);
  for (const [s, e, t] of edits) src = src.slice(0, s) + t + src.slice(e);
  fs.writeFileSync(file, src);
  console.log(file, edits.length);
}
