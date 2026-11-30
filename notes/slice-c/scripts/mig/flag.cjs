// node flag.cjs <file>...: list each getAppContext()/testApp() read that may
// not read the useAppContext() app, because an earlier call in the same test
// or hook, or a beforeEach of an enclosing describe, installs another
// context (createApp, patchConfig, useConfig, installTestSkills, ...). Also
// lists reads inside helpers, with the helper's call sites that come after
// an install. Files with no flags can take the simple testApp() rewrite.
// --json prints {file: {flags: [...], helpers: [...]}}.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const args = process.argv.slice(2);
const json = args.includes("--json");
const files = args.filter((a) => a !== "--json");
const INSTALL = new Set([
  "createApp", "createGitHubApp", "patchConfig", "useConfig", "installTestSkills",
  "installTestAppContext", "installFreshAppContext", "installPluginRuntime",
  "createEvalOAuthAccountApp", "useGitHubEvents", "inboxItemCardHarness",
  "installAppContext",
]);
const HOOKS = new Set(["it", "test", "beforeEach", "beforeAll", "afterEach", "afterAll"]);
const out = {};
for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const calleeName = (c) => {
    let e = c.expression;
    while (ts.isCallExpression(e)) e = e.expression; // it.each(...)(...)
    if (ts.isPropertyAccessExpression(e)) e = e.expression; // it.each / it.skip
    if (ts.isAwaitExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : undefined;
  };
  const isRead = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) &&
    /^(getAppContext|testApp)$/.test(n.expression.text) && n.arguments.length === 0;
  // Local functions and which of them read or install.
  const fns = new Map();
  const visitFns = (n) => {
    let name, fn;
    if (ts.isFunctionDeclaration(n) && n.name) { name = n.name.text; fn = n; }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
    if (fn) fns.set(name, fn);
    ts.forEachChild(n, visitFns);
  };
  visitFns(sf);
  const installsDirect = (node) => {
    let found = false;
    const v = (m) => {
      if (found) return;
      if (ts.isCallExpression(m)) {
        const name = calleeName(m);
        if (name && INSTALL.has(name)) found = true;
        if (name === "createAgent" && /botConfig/.test(m.getText(sf))) found = true;
      }
      ts.forEachChild(m, v);
    };
    v(node);
    return found;
  };
  const installers = new Set([...INSTALL]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, fn] of fns) {
      if (installers.has(name)) continue;
      let hit = installsDirect(fn.body ?? fn);
      if (!hit) {
        const v = (m) => { if (!hit && ts.isCallExpression(m) && installers.has(calleeName(m))) hit = true; ts.forEachChild(m, v); };
        v(fn.body ?? fn);
      }
      if (hit) { installers.add(name); grew = true; }
    }
  }
  const isInstallCall = (m) => {
    if (!ts.isCallExpression(m)) return undefined;
    const name = calleeName(m);
    if (name === "createAgent" && /botConfig/.test(m.getText(sf))) return "createAgent(botConfig)";
    return name && installers.has(name) ? name : undefined;
  };
  // The hook callback (it/test/beforeEach...) that holds n, if any.
  const hookOf = (n) => {
    for (let p = n.parent; p; p = p.parent) {
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isCallExpression(p.parent) &&
        HOOKS.has(calleeName(p.parent))) return p;
    }
    return undefined;
  };
  const helperOf = (n) => {
    for (let p = n.parent; p; p = p.parent) {
      for (const [name, fn] of fns) if (fn === p && !hookOf(fn)) return name;
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isCallExpression(p.parent) &&
        HOOKS.has(calleeName(p.parent))) return undefined;
    }
    return undefined;
  };
  const installBefore = (scope, pos) => {
    let hit;
    const v = (m) => {
      if (hit) return;
      if (m.getEnd() <= pos) { const name = isInstallCall(m); if (name) { hit = `${name}@${line(m)}`; return; } }
      if (m.getStart(sf) < pos) ts.forEachChild(m, v);
    };
    v(scope.body ?? scope);
    return hit;
  };
  // beforeEach/beforeAll in an enclosing describe (or the file) that install.
  const describeInstall = (n) => {
    for (let p = n.parent; p; p = p.parent) {
      const block = ts.isSourceFile(p) ? p : ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
        ts.isCallExpression(p.parent) && calleeName(p.parent) === "describe") ? p.body : undefined;
      if (!block || !block.statements) continue;
      for (const st of block.statements) {
        if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
        const name = calleeName(st.expression);
        if (name !== "beforeEach" && name !== "beforeAll") continue;
        const cb = st.expression.arguments[0];
        if (!cb || hookOf(n) === cb) continue;
        const hit = installBefore(cb, cb.getEnd());
        if (hit) return `describe-hook ${hit}`;
      }
    }
    return undefined;
  };
  const flags = [];
  const helpers = new Map();
  const reads = [];
  const v = (m) => { if (isRead(m)) reads.push(m); ts.forEachChild(m, v); };
  v(sf);
  for (const r of reads) {
    const h = helperOf(r);
    if (h) { helpers.set(h, (helpers.get(h) ?? 0) + 1); continue; }
    const hook = hookOf(r);
    const why = (hook && installBefore(hook, r.getStart(sf))) || describeInstall(r);
    if (why) flags.push({ line: line(r), why });
  }
  // Helper call sites after an install.
  const sites = [];
  const vs = (m) => {
    if (ts.isCallExpression(m) && helpers.has(calleeName(m)) && ts.isIdentifier(m.expression)) {
      const hook = hookOf(m);
      const why = (hook && installBefore(hook, m.getStart(sf))) || describeInstall(m);
      if (why) sites.push({ line: line(m), helper: calleeName(m), why });
    }
    ts.forEachChild(m, vs);
  };
  vs(sf);
  out[file] = { reads: reads.length, flags, helpers: [...helpers], sites };
}
if (json) console.log(JSON.stringify(out, null, 1));
else for (const [f, r] of Object.entries(out)) {
  console.log(`${f.split("/").pop()} reads=${r.reads} flags=${r.flags.length} helpers=${r.helpers.map(([n, c]) => n + ":" + c).join(",") || "-"} sites=${r.sites.length}`);
}
