// After each createApp(...) statement, close its context when the test ends.
// For files that import createApp dynamically. Usage: node closeapp.cjs files...
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
for (const file of process.argv.slice(2)) {
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "createApp") {
      let st = n; while (st && !ts.isStatement(st)) st = st.parent;
      // Find the object binding pattern on the left side.
      let pat;
      const find = (m) => { if (!pat && ts.isObjectBindingPattern(m)) pat = m; if (!pat && ts.isObjectLiteralExpression(m) && m.parent && ts.isBinaryExpression(m.parent)) pat = m; ts.forEachChild(m, find); };
      ts.forEachChild(st, (c) => { if (c !== n) find(c); });
      let name;
      if (pat) for (const el of pat.elements ?? pat.properties) {
        const prop = el.propertyName ? el.propertyName.getText(sf) : el.name?.getText(sf);
        if (prop === "context") name = el.name ? el.name.getText(sf) : el.initializer ? el.initializer.getText(sf) : "context";
        if (ts.isPropertyAssignment?.(el) && el.name.getText(sf) === "context") name = el.initializer.getText(sf);
        if (ts.isShorthandPropertyAssignment?.(el) && el.name.getText(sf) === "context") name = "context";
      }
      const line = sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
      if (!name) { console.log(`MANUAL ${file}:${line} no context binding`); return; }
      const indent = text.slice(text.lastIndexOf("\n", st.getStart(sf)) + 1, st.getStart(sf));
      edits.push({ pos: st.getEnd(), text: `\n${indent}onTestFinished(() => ${name}.close());` });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  edits.sort((a, b) => b.pos - a.pos);
  let out = text;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.pos);
  const vitestImport = sf.statements.find((s) => ts.isImportDeclaration(s) && s.moduleSpecifier.getText(sf) === '"vitest"' && !s.importClause?.isTypeOnly);
  if (edits.length && !/\bonTestFinished\b/.test(text)) {
    if (vitestImport) {
      const nb = vitestImport.importClause.namedBindings; const last = nb.elements[nb.elements.length - 1];
      const at = last.getEnd(); out = out.slice(0, at) + ", onTestFinished" + out.slice(at);
    } else out = 'import { onTestFinished } from "vitest";\n' + out;
  }
  fs.writeFileSync(file, out);
  console.log(`${file} closes=${edits.length}`);
}
