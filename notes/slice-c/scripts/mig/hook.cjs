// Pass 4: turn `beforeEach(() => { ...pre; installTestAppContext(X); ...post })`
// into `beforeEach(pre)`, `useAppContext(X);`, `beforeEach(post)`, so the
// install keeps its place in hook order. Usage: node hook.cjs <files...>
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");

for (const file of process.argv.slice(2)) {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const visit = (n) => {
    if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "beforeEach") {
      const fn = n.expression.arguments[0];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body)) {
        const stmts = fn.body.statements;
        const idx = stmts.findIndex((s) => {
          if (!ts.isExpressionStatement(s)) return false;
          let e = s.expression;
          if (ts.isParenthesizedExpression(e)) e = e.expression;
          if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) e = e.right;
          return ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "installTestAppContext";
        });
        if (idx >= 0) {
          const s = stmts[idx];
          let e = s.expression;
          let assign;
          if (ts.isParenthesizedExpression(e)) e = e.expression;
          if (ts.isBinaryExpression(e)) { assign = e.left.getText(sf); e = e.right; }
          const arg = e.arguments.map((a) => a.getText(sf)).join(", ");
          const async = fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
          const indent = " ".repeat(sf.getLineAndCharacterOfPosition(n.getStart(sf)).character);
          const body = (list) => list.map((x) => indent + "  " + x.getText(sf).replace(/\n/g, "\n")).join("\n");
          const pre = stmts.slice(0, idx);
          const post = stmts.slice(idx + 1);
          const parts = [];
          if (pre.length) parts.push(`beforeEach(${async}() => {\n${body(pre)}\n${indent}});`);
          parts.push(`useAppContext(${arg});`);
          const postText = [assign ? `${indent}  ${assign} = getAppContext();` : null, post.length ? body(post) : null].filter(Boolean).join("\n");
          if (postText) parts.push(`beforeEach(${async}() => {\n${postText}\n${indent}});`);
          edits.push({ pos: n.getStart(sf), end: n.getEnd(), text: parts.join(`\n${indent}`) });
          return;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!edits.length) { console.log(`SKIP ${file}`); continue; }
  edits.sort((a, b) => b.pos - a.pos);
  let out = src;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  if (!/\buseAppContext\b/.test(src)) {
    out = out.replace(/import \{([^}]*)\binstallTestAppContext\b([^}]*)\} from "((?:\.\.\/)+fixtures\/app-context)";/, (m, a, b, p) => `import {${a}installTestAppContext,${b.replace(/^,/, "")} useAppContext } from "${p}";`);
  }
  fs.writeFileSync(file, out);
  console.log(`OK ${file} hooks=${edits.length}`);
}
