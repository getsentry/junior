// Replace createApp(...) calls in tests with createTestApp(...), which closes
// the app when the test ends. Usage: node testapp.cjs [--dry] files...
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const dry = args[0] === "--dry";
const files = dry ? args.slice(1) : args;
const FIXTURE = "/vercel/sandbox/repos/junior/packages/junior/tests/fixtures/app-context";
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  if (/import\(\s*["'](@\/app|@sentry\/junior)["']\s*\)/.test(text)) { console.log(`MANUAL ${file} dynamic import of the app module`); continue; }
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const calls = []; const manual = []; let otherRefs = 0; let importSpec;
  const hookName = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) ? n.expression.text : ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) ? n.expression.getText(sf) : undefined;
  const visit = (n) => {
    if (ts.isImportSpecifier(n) && n.name.text === "createApp") importSpec = n;
    else if (ts.isIdentifier(n) && n.text === "createApp" && !(n.parent && ts.isImportSpecifier(n.parent))) {
      if (ts.isCallExpression(n.parent) && n.parent.expression === n) {
        // The first function around the call decides: a test, hook, or helper
        // callback runs during a test; a describe or beforeAll callback does not.
        let p = n.parent.parent, ok = false;
        while (p && !ts.isSourceFile(p)) {
          if (ts.isFunctionLike(p)) {
            const callee = p.parent && ts.isCallExpression(p.parent) ? hookName(p.parent) : undefined;
            ok = !(callee && /^(beforeAll|afterAll|describe)(\.|$)/.test(callee));
            break;
          }
          p = p.parent;
        }
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        if (ok) calls.push(n); else manual.push(`${file}:${line} createApp outside a test`);
      } else otherRefs++;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (manual.length) { manual.forEach((m) => console.log("MANUAL " + m)); continue; }
  if (!calls.length) continue;
  if (!importSpec) { console.log(`MANUAL ${file} no createApp import`); continue; }
  const edits = calls.map((n) => ({ pos: n.getStart(sf), end: n.getEnd(), text: "createTestApp" }));
  if (otherRefs === 0) {
    const named = importSpec.parent; const decl = named.parent.parent;
    if (named.elements.length === 1) {
      edits.push({ pos: decl.getFullStart(), end: decl.getEnd(), text: "" });
    } else {
      const i = named.elements.indexOf(importSpec);
      const start = i === 0 ? importSpec.getStart(sf) : named.elements[i - 1].getEnd();
      const end = i === 0 ? named.elements[1].getStart(sf) : importSpec.getEnd();
      edits.push({ pos: start, end, text: "" });
    }
  }
  let rel = path.relative(path.dirname(path.resolve(file)), FIXTURE);
  if (!rel.startsWith(".")) rel = "./" + rel;
  const existing = sf.statements.find((s) => ts.isImportDeclaration(s) && /fixtures\/app-context["']$|^["']\.\/app-context["']$/.test(s.moduleSpecifier.getText(sf)) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) && !s.importClause.isTypeOnly);
  if (existing) {
    const nb = existing.importClause.namedBindings;
    const last = nb.elements[nb.elements.length - 1];
    edits.push({ pos: last.getEnd(), end: last.getEnd(), text: ", createTestApp" });
  } else {
    const lastImport = [...sf.statements].reverse().find((s) => ts.isImportDeclaration(s));
    edits.push({ pos: lastImport.getEnd(), end: lastImport.getEnd(), text: `\nimport { createTestApp } from "${rel}";` });
  }
  edits.sort((a, b) => b.pos - a.pos);
  let out = text;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  if (!dry) fs.writeFileSync(file, out);
  console.log(`${file} calls=${calls.length} dropImport=${otherRefs === 0}`);
}
