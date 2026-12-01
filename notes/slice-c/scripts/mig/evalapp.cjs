// Pass the test's `app` fixture to eval fixture calls that now take the app.
// Usage: node evalapp.cjs name1,name2 files...
const fs = require("fs");
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const [names, ...files] = process.argv.slice(2);
const FNS = new Set(names.split(","));
function helperName(fn) {
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
  return undefined;
}
for (const file of files) {
  const fns = new Set(FNS);
  let text = fs.readFileSync(file, "utf8");
  const manual = [];
  for (let pass = 0; pass < 5; pass++) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const edits = [];
    const patterns = new Set();
    const helpers = new Map();
    const isTestCall = (n) => ts.isCallExpression(n) && ((ts.isIdentifier(n.expression) && /^(test|it)$/.test(n.expression.text)) || isForCall(n));
    // `test.for(cases)(name, (testCase, context) => ...)` puts the context second.
    const isForCall = (n) => ts.isCallExpression(n) && ts.isCallExpression(n.expression) && ts.isPropertyAccessExpression(n.expression.expression) && n.expression.expression.name.text === "for" && /^(test|it)$/.test(n.expression.expression.expression.getText(sf));
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && fns.has(n.expression.text) && !(n.arguments[0] && ts.isIdentifier(n.arguments[0]) && n.arguments[0].text === "app")) {
        let p = n.parent, fn, helper;
        while (p) {
          if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent && isTestCall(p.parent)) { fn = p; break; }
          if (ts.isFunctionDeclaration(p) || ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && helperName(p) && ts.isSourceFile(p.parent.parent.parent))) { helper = p; break; }
          p = p.parent;
        }
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        const pos = n.arguments.length ? n.arguments[0].getStart(sf) : n.arguments.pos;
        const arg = { pos, end: pos, text: n.arguments.length ? "app, " : "app" };
        if (fn) {
          const param = fn.parameters[isForCall(fn.parent) ? 1 : 0];
          if (!param || !ts.isObjectBindingPattern(param.name)) manual.push(`${file}:${line} test without a destructured context`);
          else { patterns.add(param.name); edits.push(arg); }
        } else if (helper && helperName(helper)) {
          helpers.set(helper, helperName(helper)); edits.push(arg);
        } else manual.push(`${file}:${line} ${n.expression.text} outside a test or file-scope helper`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    for (const pat of patterns) {
      if (pat.elements.some((e) => e.name.getText(sf) === "app")) continue;
      const first = pat.elements[0];
      edits.push(first ? { pos: first.getStart(sf), end: first.getStart(sf), text: "app, " } : { pos: pat.getStart(sf) + 1, end: pat.getStart(sf) + 1, text: " app " });
    }
    for (const [h, name] of helpers) {
      if (h.parameters[0] && h.parameters[0].name.getText(sf) === "app") continue;
      fns.add(name);
      const pos = h.parameters.length ? h.parameters[0].getStart(sf) : h.parameters.pos;
      edits.push({ pos, end: pos, text: h.parameters.length ? "app: AppContext, " : "app: AppContext" });
    }
    if (manual.length || edits.length === 0) break;
    edits.sort((a, b) => b.pos - a.pos);
    for (const e of edits) text = text.slice(0, e.pos) + e.text + text.slice(e.end);
  }
  manual.forEach((m) => console.log("MANUAL " + m));
  if (manual.length) continue;
  if (/app: AppContext/.test(text) && !/type AppContext\b/.test(text) && !/\bAppContext\b[^\n]*from "@\/app\/context"/.test(text)) text = 'import type { AppContext } from "@/app/context";\n' + text;
  fs.writeFileSync(file, text);
  console.log(`${file} ok`);
}
