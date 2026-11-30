// Codemod: move test files off getAppContext() onto the caller-held accessor
// that useAppContext() returns. Usage: node unit.cjs <files...>
// Prints MANUAL lines for sites it does not change.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");

const TEST_FNS = /^(it|test)$/;
const SWAP = /^(useConfig|patchConfig)$/;

function calleeName(call) {
  let e = call.expression;
  // it.each(...)(name, fn), it.skip(name, fn), test.only(...)
  while (ts.isCallExpression(e)) e = e.expression;
  while (ts.isPropertyAccessExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? e.text : undefined;
}

function isGetAppContext(n) {
  return ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "getAppContext" && n.arguments.length === 0;
}

function swapCall(stmt) {
  if (!ts.isExpressionStatement(stmt)) return undefined;
  let e = stmt.expression;
  if (ts.isAwaitExpression(e)) e = e.expression;
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && SWAP.test(e.expression.text)) return e;
  return undefined;
}

for (const file of process.argv.slice(2)) {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const manual = [];
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  if (/\btestApp\b/.test(src)) {
    console.log(`MANUAL ${file}: already uses testApp`);
    continue;
  }
  // useAppContext scopes: [start, end] of the block that holds the call.
  const scopes = [];
  const findUse = (n) => {
    if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "useAppContext") {
      const holder = n.parent;
      if (ts.isSourceFile(holder) || ts.isBlock(holder)) {
        scopes.push({ start: holder.getStart(sf), end: holder.getEnd(), stmt: n });
        edits.push({ pos: n.getStart(sf), end: n.getStart(sf), text: "const testApp = " });
      } else {
        manual.push(`${file}:${line(n)} useAppContext outside a block`);
      }
    }
    ts.forEachChild(n, findUse);
  };
  findUse(sf);
  if (scopes.length === 0) {
    console.log(`MANUAL ${file}: no useAppContext`);
    continue;
  }
  const scopeOf = (pos) => {
    let best;
    for (const s of scopes) if (s.start <= pos && pos < s.end && (!best || s.start >= best.start)) best = s;
    return best;
  };
  // Per test body: swap statements and the getAppContext() calls after them.
  const replaced = new Map(); // pos -> text
  let swapName;
  const visitTests = (n) => {
    if (ts.isCallExpression(n) && TEST_FNS.test(calleeName(n) ?? "")) {
      const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
      if (fn && ts.isBlock(fn.body) && scopeOf(fn.body.getStart(sf))) {
        const stmts = fn.body.statements;
        const swaps = stmts.map(swapCall).filter(Boolean);
        if (swaps.length > 0) {
          const bodyText = fn.body.getText(sf);
          const name = /\bconfigured\b/.test(bodyText) ? "configuredApp" : "configured";
          const firstPos = swaps[0].getStart(sf);
          swaps.forEach((call, i) => {
            const stmt = call.parent.kind === ts.SyntaxKind.AwaitExpression ? call.parent.parent : call.parent;
            const decl = i === 0 ? (swaps.length > 1 ? `let ${name} = ` : `const ${name} = `) : `${name} = `;
            edits.push({ pos: stmt.getStart(sf), end: stmt.getStart(sf), text: decl });
          });
          const mark = (m) => {
            if (isGetAppContext(m) && m.getStart(sf) > firstPos) {
              // The first swap's own argument is the test's app.
              const own = m.parent === swaps[0];
              replaced.set(m.getStart(sf), own ? "testApp()" : name);
            }
            ts.forEachChild(m, mark);
          };
          mark(fn.body);
        }
        // Swaps nested deeper than the body's statements.
        const deep = (m) => {
          if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && SWAP.test(m.expression.text) && !swaps.includes(m)) {
            manual.push(`${file}:${line(m)} nested ${m.expression.text}`);
          }
          ts.forEachChild(m, deep);
        };
        deep(fn.body);
        return;
      }
    }
    if (ts.isCallExpression(n) && /^(beforeEach|beforeAll|afterEach|afterAll)$/.test(calleeName(n) ?? "")) {
      const t = n.getText(sf);
      if (/\b(useConfig|patchConfig)\(/.test(t)) manual.push(`${file}:${line(n)} ${calleeName(n)} swap`);
    }
    ts.forEachChild(n, visitTests);
  };
  visitTests(sf);
  // Every getAppContext() call.
  const all = (n) => {
    if (isGetAppContext(n)) {
      const pos = n.getStart(sf);
      if (replaced.has(pos)) {
        edits.push({ pos, end: n.getEnd(), text: replaced.get(pos) });
      } else if (scopeOf(pos)) {
        edits.push({ pos, end: n.getEnd(), text: "testApp()" });
      } else {
        manual.push(`${file}:${line(n)} getAppContext() outside a useAppContext scope`);
      }
    }
    ts.forEachChild(n, all);
  };
  all(sf);
  // Swaps outside test bodies that read the app after them.
  const createdMid = /\b(createApp|installTestAppContext|installFreshAppContext)\(/.test(src);
  if (createdMid) manual.push(`${file}: builds or installs an app mid-file; check its getAppContext() readers`);
  edits.sort((a, b) => b.pos - a.pos || b.end - a.end);
  let out = src;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  // Drop the getAppContext import when nothing reads it.
  const rest = out.replace(/import[^;]*from\s*"@\/app\/context";/g, "");
  if (!/\bgetAppContext\b/.test(rest)) {
    out = out.replace(/^import \{ getAppContext \} from "@\/app\/context";\n/m, "");
    out = out.replace(/(import \{[^}]*?)\bgetAppContext,\s*/m, "$1").replace(/(import \{[^}]*?),\s*getAppContext(\s*\})/m, "$1$2");
  }
  fs.writeFileSync(file, out);
  for (const m of manual) console.log(`MANUAL ${m}`);
  console.log(`OK ${file} edits=${edits.length}`);
}
