// Codemod: fixture functions that read getAppContext() take the app instead.
// Usage: node fixtures.cjs <pkgDir> [--write]
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const path = require("path");
const fs = require("fs");
const pkg = path.resolve(process.argv[2]);
const WRITE = process.argv.includes("--write");
const cfgPath = path.join(pkg, "tsconfig.json");
const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, pkg);
const program = ts.createProgram(parsed.fileNames.filter((f) => !f.includes("/node_modules/")), { ...parsed.options, incremental: false });
const checker = program.getTypeChecker();
const ctxFile = path.join(pkg, "src/app/context.ts");
const fixturesDir = path.join(pkg, "tests/fixtures") + path.sep;
const SKIP = new Set(["app-context.ts", "integration-app-context-setup.ts"].map((f) => fixturesDir + f));
const testsDir = path.join(pkg, "tests") + path.sep;

const resolve = (id) => {
  let s = checker.getSymbolAtLocation(id);
  if (s && s.flags & ts.SymbolFlags.Alias) { try { s = checker.getAliasedSymbol(s); } catch {} }
  return s;
};
const isGetAppContextCall = (n) =>
  ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "getAppContext" && n.arguments.length === 0 &&
  (resolve(n.expression)?.declarations ?? []).some((d) => d.getSourceFile().fileName === ctxFile);

// Top-level functions in fixtures.
const fns = new Map(); // decl node -> info
for (const sf of program.getSourceFiles()) {
  if (!sf.fileName.startsWith(fixturesDir) || SKIP.has(sf.fileName)) continue;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body) fns.set(st, { sf, name: st.name.text, fn: st, decl: st });
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) && ts.isIdentifier(d.name))
        fns.set(d, { sf, name: d.name.text, fn: d.initializer, decl: d });
    }
  }
}
const symToFn = new Map();
for (const [decl, info] of fns) { const s = checker.getSymbolAtLocation(decl.name); if (s) symToFn.set(s, info); info.sym = s; }

const flags = [];
const walk = (n, cb) => { cb(n); ts.forEachChild(n, (c) => walk(c, cb)); };
// Direct readers.
for (const info of fns.values()) {
  info.gac = []; info.calls = [];
  walk(info.fn, (n) => {
    if (isGetAppContextCall(n)) info.gac.push(n);
    if (ts.isIdentifier(n) && n !== info.decl.name) {
      const s = resolve(n); const callee = s && symToFn.get(s);
      if (callee && callee !== info) info.calls.push({ id: n, callee });
    }
  });
  info.marked = info.gac.length > 0;
}
// Top-level getAppContext outside functions.
for (const sf of program.getSourceFiles()) {
  if (!sf.fileName.startsWith(fixturesDir) || SKIP.has(sf.fileName)) continue;
  walk(sf, (n) => {
    if (!isGetAppContextCall(n)) return;
    let p = n.parent, inFn = false;
    while (p) { if ([...fns.values()].some((i) => i.fn === p)) { inFn = true; break; } p = p.parent; }
    if (!inFn) flags.push(`top-level getAppContext() ${path.relative(pkg, sf.fileName)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
  });
}
let changed = true;
while (changed) {
  changed = false;
  for (const info of fns.values()) if (!info.marked && info.calls.some((c) => c.callee.marked)) { info.marked = true; changed = true; }
}
const marked = [...fns.values()].filter((i) => i.marked);
for (const i of marked) {
  i.kind = /^use[A-Z]/.test(i.name) ? "accessor" : "value";
  const params = i.fn.parameters;
  if (params.some((p) => ts.isIdentifier(p.name) && p.name.text === "app")) flags.push(`has app param: ${i.name} ${path.relative(pkg, i.sf.fileName)}`);
  for (const c of i.calls) if (c.callee.marked && !(ts.isCallExpression(c.id.parent) && c.id.parent.expression === c.id)) flags.push(`non-call ref ${c.callee.name} in ${i.name}`);
  for (const c of i.calls) if (c.callee.marked && c.callee.kind === "accessor" && i.kind === "value") flags.push(`value fn ${i.name} calls accessor ${c.callee.name}`);
}

// Edits.
const edits = new Map(); // file -> [{pos,end,text}]
const add = (sf, pos, end, text) => { const f = sf.fileName; if (!edits.has(f)) edits.set(f, []); edits.get(f).push({ pos, end, text }); };
const testFiles = new Map(); // file -> {needAccessor, flagged}
for (const i of marked) {
  const sf = i.sf;
  const ptype = i.kind === "accessor" ? "() => AppContext" : "AppContext";
  const params = i.fn.parameters;
  const first = params.length ? params[0].getStart(sf) : null;
  if (first !== null) add(sf, first, first, `app: ${ptype}, `);
  else {
    // `()` or `async ()`: put it inside the parens.
    const open = i.fn.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.OpenParenToken);
    if (!open) { flags.push(`no parens ${i.name}`); continue; }
    add(sf, open.end, open.end, `app: ${ptype}`);
  }
  for (const n of i.gac) add(sf, n.getStart(sf), n.end, i.kind === "accessor" ? "app()" : "app");
  for (const c of i.calls) {
    if (!c.callee.marked) continue;
    const call = c.id.parent;
    if (!(ts.isCallExpression(call) && call.expression === c.id)) continue;
    const arg = c.callee.kind === "accessor" ? (i.kind === "accessor" ? "app" : "app") : (i.kind === "accessor" ? "app()" : "app");
    insertArg(sf, call, arg);
  }
}
function insertArg(sf, call, arg) {
  if (call.arguments.length) add(sf, call.arguments[0].getStart(sf), call.arguments[0].getStart(sf), `${arg}, `);
  else { const close = call.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.CloseParenToken); add(sf, close.getStart(sf), close.getStart(sf), arg); }
}
// Callers outside fixtures (tests, evals in this package).
const markedSyms = new Map(marked.map((i) => [i.sym, i]));
for (const sf of program.getSourceFiles()) {
  if (!sf.fileName.startsWith(testsDir) || sf.fileName.startsWith(fixturesDir) && !SKIP.has(sf.fileName)) continue;
  walk(sf, (n) => {
    if (!ts.isIdentifier(n)) return;
    const s = resolve(n); const callee = s && markedSyms.get(s);
    if (!callee) return;
    if (ts.isImportSpecifier(n.parent) || ts.isExportSpecifier(n.parent)) return;
    const call = n.parent;
    const rel = path.relative(pkg, sf.fileName);
    if (!(ts.isCallExpression(call) && call.expression === n)) { flags.push(`non-call ref ${callee.name} ${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`); return; }
    insertArg(sf, call, callee.kind === "accessor" ? "testApp" : "testApp()");
    testFiles.set(sf.fileName, true);
  });
}
console.log(JSON.stringify({ marked: marked.map((i) => `${path.relative(pkg, i.sf.fileName)}:${i.name}:${i.kind}${i.gac.length ? "" : "(via)"}`), flags, testFiles: [...testFiles.keys()].map((f) => path.relative(pkg, f)) }, null, 1));
if (WRITE) {
  for (const [f, es] of edits) {
    if (process.env.ONLY && !process.env.ONLY.split(",").some((o) => f.endsWith(o))) continue;
    let s = fs.readFileSync(f, "utf8");
    es.sort((a, b) => b.pos - a.pos || b.end - a.end);
    for (const e of es) s = s.slice(0, e.pos) + e.text + s.slice(e.end);
    fs.writeFileSync(f, s);
  }
  fs.writeFileSync("/tmp/jr/mig/testfiles.json", JSON.stringify([...testFiles.keys()]));
  fs.writeFileSync("/tmp/jr/mig/fixturefiles.json", JSON.stringify([...new Set(marked.map((i) => i.sf.fileName))]));
}
