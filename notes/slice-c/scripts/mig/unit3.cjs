// Pass 2: in each test body, after a statement that builds, installs or
// swaps an app, read that app instead of testApp(), directly and through
// file-local helpers that read testApp(). Usage: node unit2.cjs <files...>
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");

const BUILDERS = /^(createApp|installTestAppContext|installFreshAppContext|useConfig|patchConfig)$/;

function calleeName(call) {
  let e = call.expression;
  while (ts.isCallExpression(e)) e = e.expression;
  while (ts.isPropertyAccessExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? e.text : undefined;
}
const strip = (e) => (e && ts.isAwaitExpression(e) ? e.expression : e);
const builderCall = (e) => {
  e = strip(e);
  return e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && BUILDERS.test(e.expression.text) ? e : undefined;
};
const isTestApp = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "getAppContext" && n.arguments.length === 0;

for (const file of process.argv.slice(2)) {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const edits = [];
  const manual = [];
  // File-local helpers that read testApp(), outside test bodies.
  const helpers = new Map(); // name -> fn node
  const isTestCall = (n) => ts.isCallExpression(n) && /^(it|test|beforeEach|afterEach|beforeAll|afterAll|describe)$/.test(calleeName(n) ?? "");
  const hasTestApp = (n) => { let f = false; const v = (m) => { if (isTestApp(m)) f = true; else ts.forEachChild(m, v); }; v(n); return f; };
  const findHelpers = (n) => {
    if (isTestCall(n) && /^(it|test)$/.test(calleeName(n))) return;
    let name, fn;
    if (ts.isFunctionDeclaration(n) && n.name) { name = n.name.text; fn = n; }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
    if (fn && hasTestApp(fn)) helpers.set(name, fn);
    ts.forEachChild(n, findHelpers);
  };
  findHelpers(sf);
  const used = new Set(); // helpers that some test calls after a build
  const bodies = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && /^(it|test)$/.test(calleeName(n) ?? "")) {
      const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
      if (fn && ts.isBlock(fn.body)) bodies.push(fn.body);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const plan = []; // { body, from, cur }
  for (const body of bodies) {
    const text = body.getText(sf);
    const free = (c) => c.find((x) => !new RegExp(`\\b${x}\\b`).test(text));
    let cur;
    for (const stmt of body.statements) {
      if (cur) {
        const rewrite = (m) => {
          if (isTestApp(m)) { edits.push({ pos: m.getStart(sf), end: m.getEnd(), text: cur }); return; }
          if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && helpers.has(m.expression.text)) {
            used.add(m.expression.text);
            const open = m.arguments.pos;
            edits.push({ pos: open, end: open, text: m.arguments.length ? `${cur}, ` : cur, helperArg: true });
          }
          ts.forEachChild(m, rewrite);
        };
        rewrite(stmt);
      }
      let call;
      if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1 && (call = builderCall(stmt.declarationList.declarations[0].initializer))) {
        const d = stmt.declarationList.declarations[0];
        const isApp = call.expression.text === "createApp";
        if (ts.isIdentifier(d.name)) cur = isApp ? `${d.name.text}.context` : d.name.text;
        else if (ts.isObjectBindingPattern(d.name)) {
          const el = d.name.elements.find((e) => (e.propertyName ?? e.name).getText(sf) === "context");
          if (el) cur = el.name.getText(sf);
          else manual.push(`${file}:${line(stmt)} createApp binding without context`);
        }
      } else if (ts.isExpressionStatement(stmt) && (call = builderCall(stmt.expression))) {
        const isApp = call.expression.text === "createApp";
        const name = free(isApp ? ["created", "createdApp"] : ["app", "builtApp"]);
        if (cur && !isApp) {
          // A swap over an earlier app keeps that app in its own name.
        }
        edits.push({ pos: stmt.getStart(sf), end: stmt.getStart(sf), text: `const ${name} = ` });
        cur = isApp ? `${name}.context` : name;
      }
    }
  }
  // Helpers that some test reads after a build take the app first.
  for (const name of used) { manual.push(`${file}: helper ${name} reads the global after a build`); continue;
    const fn = helpers.get(name);
    const open = fn.parameters.pos;
    edits.push({ pos: open, end: open, text: fn.parameters.length ? "app: AppContext, " : "app: AppContext" });
    const inner = (m) => { if (isTestApp(m)) edits.push({ pos: m.getStart(sf), end: m.getEnd(), text: "app" }); ts.forEachChild(m, inner); };
    inner(fn.body);
    // Other call sites pass the test's app.
    const calls = (m) => {
      if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && m.expression.text === name) {
        const open = m.arguments.pos;
        if (!edits.some((e) => e.helperArg && e.pos === open)) edits.push({ pos: open, end: open, text: m.arguments.length ? "testApp(), " : "testApp()" });
      }
      ts.forEachChild(m, calls);
    };
    calls(sf);
    manual.push(`${file}: helper ${name} now takes app`);
  }
  if (edits.length === 0) { console.log(`SKIP ${file}`); continue; }
  edits.sort((a, b) => b.pos - a.pos || b.end - a.end);
  let out = src;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  if (used.size && !/\btype AppContext\b|\bAppContext\b[^"]*\}\s*from "@\/app\/context"/.test(out)) {
    out = `import type { AppContext } from "@/app/context";\n` + out;
  }
  fs.writeFileSync(file, out);
  for (const m of manual) console.log(`NOTE ${m}`);
  console.log(`OK ${file} edits=${edits.length}`);
}
