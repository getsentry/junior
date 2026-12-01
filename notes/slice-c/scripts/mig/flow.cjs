// node flow.cjs [--dry] <file>...: move a test file's getAppContext()
// reads to the app that each read meant: the app an earlier install in the
// same test or hook returned (createApp, patchConfig, useConfig, ...), the
// app a describe's beforeEach installed (held in a describe `let`), the app
// a helper takes as its first param, or else the file's useAppContext()
// app (`testApp()`). Prints MANUAL lines for shapes it cannot rewrite; it
// writes nothing for a file with a MANUAL line.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const dry = args.includes("--dry");
const returnsArg = args.find((a) => a.startsWith("--returns="));
// --only-get: leave testApp() reads alone.
const ONLY_GET = args.includes("--only-get");
// --creates=name:field,...: local helpers that return { [field]: app }.
const createsArg = args.find((a) => a.startsWith("--creates="));
const CREATES_FIELD = new Map((createsArg ? createsArg.slice(10).split(",") : []).map((x) => x.split(":")));
const files = args.filter((a) => !a.startsWith("--"));
const RETURNS_APP = new Set([
  "patchConfig", "useConfig", "installTestAppContext", "installFreshAppContext",
  "installPluginRuntime", "createEvalOAuthAccountApp", "useGitHubEvents",
]);
for (const n of returnsArg ? returnsArg.slice(10).split(",") : []) RETURNS_APP.add(n);
const MANUAL_INSTALL = new Set(["installAppContext", "inboxItemCardHarness", "connectMcpTools", "installConfig"]);
const CREATES = new Set(["createApp", "createGitHubApp"]);
const HOOKS = new Set(["it", "test", "beforeEach", "beforeAll", "afterEach", "afterAll"]);

for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  const program = ts.createProgram([file], { noResolve: true, noLib: true, allowJs: false, types: [] });
  const sf = program.getSourceFile(file);
  const checker = program.getTypeChecker();
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const manual = [];
  const edits = [];
  const edit = (pos, end, text) => edits.push({ pos, end, text });
  const calleeName = (c) => {
    let e = c.expression;
    while (ts.isCallExpression(e)) e = e.expression;
    if (ts.isPropertyAccessExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : undefined;
  };
  const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
  const isHookFn = (n) => (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent) && HOOKS.has(calleeName(n.parent)) && n.parent.arguments.includes(n);
  const isDescribeFn = (n) => (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent) && calleeName(n.parent) === "describe";
  // Local named functions.
  const fns = new Map();
  const fnName = new Map();
  const collect = (n) => {
    let name, fn;
    if (ts.isFunctionDeclaration(n) && n.name && n.body) { name = n.name.text; fn = n; }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
    // A closure in a test does not replace a file helper of the same name.
    const nested = (x) => { for (let p = x.parent; p; p = p.parent) if (isHookFn(p)) return true; return false; };
    if (fn && !(fns.has(name) && !nested(fns.get(name)) && nested(fn))) { fns.set(name, fn); fnName.set(fn, name); }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  // A scope is a hook callback or a named helper. Nested arrows belong to it.
  const inHook = (n) => { for (let p = n.parent; p; p = p.parent) if (isHookFn(p)) return true; return false; };
  const scopeOf = (n) => {
    for (let p = n.parent; p; p = p.parent) {
      if (isHookFn(p)) return p;
      if (fnName.has(p) && !inHook(p)) return p;
    }
    return undefined;
  };
  const isRead = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (ONLY_GET ? /^getAppContext$/ : /^(getAppContext|testApp)$/).test(n.expression.text) && n.arguments.length === 0;
  const all = [];
  const walk = (n) => { all.push(n); ts.forEachChild(n, walk); };
  walk(sf);
  const used = new Set(all.filter(ts.isIdentifier).map((i) => i.text));
  // Local installers: helpers that install an app context.
  const installers = new Set([...RETURNS_APP, ...MANUAL_INSTALL, ...CREATES, "installTestSkills"]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, fn] of fns) {
      if (installers.has(name)) continue;
      let hit = false;
      const v = (m) => { if (!hit && ts.isCallExpression(m) && (installers.has(calleeName(m)) || (calleeName(m) === "createAgent" && /botConfig/.test(m.getText(sf))))) hit = true; if (!hit) ts.forEachChild(m, v); };
      v(fn.body);
      if (hit) { installers.add(name); grew = true; }
    }
  }
  const installName = (c) => {
    const name = calleeName(c);
    if (name === "createAgent" && /botConfig/.test(c.getText(sf))) return "createAgent";
    return installers.has(name) ? name : undefined;
  };
  const stmtOf = (n) => { let p = n; while (p.parent && !ts.isBlock(p.parent) && !ts.isSourceFile(p.parent)) p = p.parent; return p; };
  // installs[scope] = [{end, name, block}]
  const installs = new Map();
  const describeApps = new Map(); // describe body block -> name
  const describeManual = new Map(); // describe body block -> install it cannot name
  const reserved = new Set(); // names of the outer lets that this run adds
  const picked = new Map(); // scope -> names that this run declared in it
  const pick = (scope, base) => {
    const text = scope.getText(sf);
    const taken = picked.get(scope) ?? new Set();
    for (const n of [base, "configured", "patched", "updated", ...[2, 3, 4, 5, 6].map((i) => `${base}${i}`)]) {
      if (!taken.has(n) && !reserved.has(n) && ![...describeApps.values()].includes(n) && !new RegExp(`\\b${n}\\b`).test(text)) { taken.add(n); picked.set(scope, taken); return n; }
    }
    return undefined;
  };
  const outerLets = new Map(); // variable statement -> context let added after it
  const declName = new Map();
  for (const [name, fn] of fns) declName.set(name, ts.isFunctionDeclaration(fn) ? fn.name : fn.parent.name);
  const symOf = (id) => { try { return checker.getSymbolAtLocation(id); } catch { return undefined; } };
  const refsTo = (h) => {
    const sym = symOf(declName.get(h));
    return all.filter((x) => ts.isIdentifier(x) && x.text === h && x !== declName.get(h) && (!sym || symOf(x) === sym));
  };
  const hookDescribeBody = (scope) => {
    if (!isHookFn(scope) || !/^before/.test(calleeName(scope.parent))) return undefined;
    const holder = scope.parent.parent?.parent;
    if (holder && ts.isSourceFile(holder)) return sf;
    if (holder && ts.isBlock(holder) && isDescribeFn(holder.parent)) return holder;
    return undefined;
  };
  const addInstall = (scope, entry) => {
    entry.body = hookDescribeBody(scope);
    installs.set(scope, [...(installs.get(scope) ?? []), entry]);
    const body = hookDescribeBody(scope);
    if (body && entry.manual) describeManual.set(body, entry.manual);
    if (body && entry.name && !entry.block) describeApps.set(body, entry.name);
  };
  const helperSets = new Map(); // installer helper -> outer name it assigns
  const factories = new Set(); // helpers that now return the app they install
  const pending = [];
  const hasValuedReturn = (fn) => {
    let hit = false;
    const v = (m) => { if (hit || (m !== fn && isFn(m))) return; if (ts.isReturnStatement(m) && m.expression) hit = true; ts.forEachChild(m, v); };
    v(fn.body); return hit;
  };
  const factoryEdits = new Map();
  const capture = (c, name, scope, field, deps = []) => {
    const ce = [];
    const cedit = (pos, end, text) => ce.push({ pos, end, text });
    let e = c; if (ts.isAwaitExpression(e.parent)) e = e.parent;
    let p = e.parent;
    while (ts.isParenthesizedExpression(p)) p = p.parent;
    const stmt = stmtOf(c);
    const block = stmt.parent;
    let cur; let outer = false;
    if (ts.isVariableDeclaration(p) && p.initializer && (p.initializer === e || ts.isParenthesizedExpression(p.initializer))) {
      if (ts.isIdentifier(p.name)) cur = field ? `${p.name.text}.${field}` : p.name.text;
      else if (ts.isObjectBindingPattern(p.name) && field) {
        const el = p.name.elements.find((x) => (x.propertyName ?? x.name).getText(sf) === field);
        if (el) cur = el.name.getText(sf);
        else { cur = pick(scope, "appContext"); if (!cur) return manual.push(`${line(c)} no free name`); cedit(p.name.elements.end, p.name.elements.end, `, ${field}: ${cur}`); }
      } else return manual.push(`${line(c)} ${name} capture shape`);
    } else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right.end === e.end) {
      outer = true;
      if (ts.isIdentifier(p.left)) cur = field ? `${p.left.text}.${field}` : p.left.text;
      else if (ts.isObjectLiteralExpression(p.left) && field) {
        const el = p.left.properties.find((x) => (x.name ?? x).getText(sf) === field);
        if (el) cur = ts.isShorthandPropertyAssignment(el) ? el.name.text : el.initializer.getText(sf);
        else {
          // Hold the context next to the variable that the call assigns.
          const first = p.left.properties[0];
          const target = first && (ts.isShorthandPropertyAssignment(first) ? first.name : first.initializer);
          const decl = first && (ts.isShorthandPropertyAssignment(first) ? checker.getShorthandAssignmentValueSymbol(first) : symOf(target))?.valueDeclaration;
          const vs = decl && decl.parent?.parent;
          if (!vs || !ts.isVariableStatement(vs)) return manual.push(`${line(c)} ${name} destructure without ${field}`);
          if (outerLets.has(vs)) cur = outerLets.get(vs);
          else {
            cur = ["appContext", "testContext", "builtContext"].find((n) => !reserved.has(n) && !new RegExp(`\\b${n}\\b`).test(src));
            reserved.add(cur);
            outerLets.set(vs, cur);
            const indent = src.slice(src.lastIndexOf("\n", vs.getStart(sf)) + 1, vs.getStart(sf));
            cedit(vs.end, vs.end, `\n${indent}let ${cur}: AppContext;`);
          }
          cedit(p.left.properties.end, p.left.properties.end, `, ${field}: ${cur}`);
        }
      } else return manual.push(`${line(c)} ${name} assign shape`);
    } else if (ts.isExpressionStatement(p)) {
      const body = hookDescribeBody(scope);
      if (body && block !== scope.body) return manual.push(`${line(c)} ${name} bare in a nested block`);
      if (body) {
        outer = true;
        cur = describeApps.get(body) ?? pick(body === sf ? sf : body.parent, "appContext");
        reserved.add(cur);
        if (!cur) return manual.push(`${line(c)} no free name`);
        if (!describeApps.has(body)) {
          const hookStmt = scope.parent.parent;
          const indent = src.slice(src.lastIndexOf("\n", hookStmt.getStart(sf)) + 1, hookStmt.getStart(sf));
          cedit(hookStmt.getStart(sf), hookStmt.getStart(sf), `let ${cur}: AppContext;\n${indent}`);
        }
        if (field) { cedit(e.getStart(sf), e.getStart(sf), `({ ${field}: ${cur} } = `); cedit(e.end, e.end, ")"); }
        else cedit(e.getStart(sf), e.getStart(sf), `${cur} = `);
      } else {
        cur = pick(scope, CREATES.has(name) ? "appContext" : "configured");
        if (!cur) return manual.push(`${line(c)} no free name`);
        cedit(e.getStart(sf), e.getStart(sf), field ? `const { ${field}: ${cur} } = ` : `const ${cur} = `);
        // A helper that installs an app returns it, so its callers read it.
        if (fnName.has(scope) && !isHookFn(scope) && !hasValuedReturn(scope) && ts.isBlock(scope.body)) {
          const h = fnName.get(scope);
          if (!factories.has(h)) {
            factories.add(h);
            const close = scope.body.end - 1;
            const indent = src.slice(src.lastIndexOf("\n", stmt.getStart(sf)) + 1, stmt.getStart(sf));
            factoryEdits.set(h, []);
            factoryEdits.get(h).push({ pos: close, end: close, text: `${indent}return ${cur};\n${src.slice(src.lastIndexOf("\n", close) + 1, close)}`.replace(/\n[^\n]*$/, "") + "\n" });
            if (scope.type && /^Promise<void>$|^void$/.test(scope.type.getText(sf))) factoryEdits.get(h).push({ pos: scope.type.getStart(sf), end: scope.type.end, text: /Promise/.test(scope.type.getText(sf)) ? "Promise<AppContext>" : "AppContext" });
          }
        }
      }
    } else {
      return addInstall(scope, { end: stmt.end, manual: `${line(c)} ${name} used inline` });
    }
    addInstall(scope, { end: stmt.end, name: cur, block: outer ? null : block, kind: name, edits: ce, deps });
    if (outer && fnName.has(scope) && !isHookFn(scope)) helperSets.set(fnName.get(scope), cur);
  };
  for (const c of all.filter(ts.isCallExpression)) {
    const name = installName(c);
    if (!name) continue;
    const scope = scopeOf(c);
    if (!scope) { manual.push(`${line(c)} install ${name} outside a test or helper`); continue; }
    if (CREATES_FIELD.has(name)) { capture(c, name, scope, CREATES_FIELD.get(name)); continue; }
    if (fns.has(name) && !RETURNS_APP.has(name)) { pending.push({ c, name, scope }); continue; }
    if (MANUAL_INSTALL.has(name) || name === "createAgent" || (!RETURNS_APP.has(name) && !CREATES.has(name) && name !== "installTestSkills")) {
      addInstall(scope, { end: stmtOf(c).end, manual: `${line(c)} ${name}` });
      continue;
    }
    capture(c, name, scope, CREATES.has(name) ? "context" : name === "installTestSkills" ? "app" : undefined);
  }
  // Calls of local installers: a factory returns its app; a helper that
  // assigns an outer app acts as an install of it.
  for (const { c, name, scope } of pending) {
    const set = helperSets.get(name);
    if (factories.has(name)) capture(c, name, scope, undefined, [name]);
    else if (set) addInstall(scope, { end: stmtOf(c).end, name: set, block: null, kind: name, deps: [name] });
    else addInstall(scope, { end: stmtOf(c).end, manual: `${line(c)} ${name}` });
  }
  for (const v of installs.values()) v.sort((a, b) => a.end - b.end);
  const within = (n, block) => !block || (n.pos >= block.pos && n.end <= block.end);
  const describeAppFor = (n, scope) => {
    for (let p = n.parent; p; p = p.parent) {
      if (isDescribeFn(p) && describeApps.has(p.body)) return [describeApps.get(p.body), p.body];
    }
    return [describeApps.get(sf), sf];
  };
  const needsApp = new Set();
  const paramNames = new Map();
  const paramName = (h) => {
    if (!paramNames.has(h)) {
      const text = fns.get(h).getText(sf).replace(/\b(getAppContext|testApp)\(\)/g, "");
      paramNames.set(h, ["app", "appContext", "context", "ctx"].find((n) => !reserved.has(n) && !new RegExp(`\\b${n}\\b`).test(text)));
    }
    return paramNames.get(h);
  };
  const applied = new Set();
  const use = (entry) => {
    if (applied.has(entry)) return;
    applied.add(entry);
    for (const e of entry.edits ?? []) edit(e.pos, e.end, e.text);
    for (const h of entry.deps ?? []) {
      for (const e of factoryEdits.get(h) ?? []) edit(e.pos, e.end, e.text);
      factoryEdits.delete(h);
      for (const i of installs.get(fns.get(h)) ?? []) if (i.name) use(i);
    }
  };
  const kinds = new Set();
  const describeKind = new Map();
  for (const v of installs.values()) for (const i of v) if (i.name && !i.block) describeKind.set(i.name, i.kind);
  const resolve = (n) => {
    const scope = scopeOf(n);
    if (!scope) return undefined;
    // A closure in a test can run after an install that comes after it.
    if (isHookFn(scope)) {
      for (let p = n.parent; p && p !== scope; p = p.parent) {
        if (isFn(p) && (installs.get(scope) ?? []).some((i) => i.end > p.getStart(sf) && i.end <= scope.end)) {
          return { manual: `closure at ${line(p)} with a later install` };
        }
      }
    }
    const list = (installs.get(scope) ?? []).filter((i) => i.end <= n.getStart(sf) && within(n, i.block));
    const last = list[list.length - 1];
    if (last) { if (!last.manual) { kinds.add(last.kind); use(last); } return last.manual ? { manual: last.manual } : { text: last.name }; }
    if (isHookFn(scope)) {
      for (let p = n.parent; p; p = p.parent) {
        const body = isDescribeFn(p) ? p.body : ts.isSourceFile(p) ? p : undefined;
        if (body && describeManual.has(body) && !hookDescribeBody(scope)) return { manual: "describe hook " + describeManual.get(body) };
      }
      const [d, dbody] = describeAppFor(n, scope);
      // The hook that installs the describe app reads the previous app before it.
      if (d && !(installs.get(scope) ?? []).some((i) => i.name === d && !i.block)) { kinds.add("describe:" + describeKind.get(d)); for (const v of installs.values()) for (const i of v) if (i.name === d && i.body === dbody) use(i); return { text: d }; }
      return { text: "testApp()" };
    }
    needsApp.add(fnName.get(scope));
    return { text: paramName(fnName.get(scope)) };
  };
  for (const r of all.filter(isRead)) {
    const res = resolve(r);
    if (!res) { manual.push(`${line(r)} read outside a test or helper`); continue; }
    if (res.manual) { manual.push(`${line(r)} read after ${res.manual}`); continue; }
    if (res.text !== r.getText(sf)) edit(r.getStart(sf), r.end, res.text);
  }
  // Helpers that read take the app first; their callers pass theirs.
  const done = new Set();
  let more = true;
  while (more) {
    more = false;
    for (const h of [...needsApp]) {
      if (done.has(h)) continue;
      done.add(h); more = true;
      const fn = fns.get(h);
      const pn = paramName(h);
      if (!pn) { manual.push(`${line(fn)} helper ${h} has no free param name`); continue; }
      edit(fn.parameters.pos, fn.parameters.pos, fn.parameters.length ? `${pn}: AppContext, ` : `${pn}: AppContext`);
      for (const id of refsTo(h)) {
        const p = id.parent;
        if (ts.isCallExpression(p) && p.expression === id) {
          const res = resolve(p);
          if (!res) { manual.push(`${line(p)} ${h} called outside a test or helper`); continue; }
          if (res.manual) { manual.push(`${line(p)} ${h} called after ${res.manual}`); continue; }
          const at = p.arguments.pos;
          edit(at, at, p.arguments.length ? `${res.text}, ` : res.text);
        } else if (!(ts.isPropertyAccessExpression(p) && p.name === id) && !(ts.isPropertyAssignment(p) && p.name === id) && !ts.isTypeQueryNode(p)) {
          manual.push(`${line(id)} helper ${h} passed by reference`);
        }
      }
    }
  }
  if (manual.length) { for (const m of manual) console.log(`MANUAL ${path.basename(file)}:${m}`); }
  edits.sort((a, b) => b.pos - a.pos || b.end - a.end);
  let out = src;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  // Imports.
  out = out.replace(/import \{ getAppContext \} from "@\/app\/context";\n/, "");
  out = out.replace(/import \{([^}]*)\bgetAppContext,\s*([^}]*)\} from "@\/app\/context";/, (m, a, b) => `import {${a}${b}} from "@/app/context";`);
  out = out.replace(/import \{([^}]*),\s*getAppContext\s*\} from "@\/app\/context";/, (m, a) => `import {${a} } from "@/app/context";`);
  if (/\bAppContext\b/.test(out.replace(/import[^;]*;/g, "")) && !/\btype AppContext\b|import type \{[^}]*\bAppContext\b/.test(out)) {
    out = `import type { AppContext } from "@/app/context";\n` + out;
  }
  if (out.includes("testApp()") && !/const testApp = useAppContext\(/.test(out)) {
    const rel = path.relative(path.dirname(file), "tests/fixtures/app-context").replace(/^(?!\.)/, "./");
    const lines = out.split("\n");
    let last = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("import ")) { let j = i; while (!lines[j].trimEnd().endsWith(";")) j++; last = j; i = j; }
      else if (lines[i].trim() === "" || /^\s*(\/\/|\/\*|\*)/.test(lines[i])) continue;
      else break;
    }
    const existing = out.match(new RegExp(`import \\{([^}]*)\\} from "${rel.replace(/[.\/]/g, "\\$&")}";`));
    if (existing) out = out.replace(existing[0], `import {${existing[1].replace(/\s*$/, "")}, useAppContext } from "${rel}";`);
    else lines.splice(last + 1, 0, `import { useAppContext } from "${rel}";`);
    const l2 = existing ? out.split("\n") : lines;
    let end = -1;
    for (let i = 0; i < l2.length; i++) {
      if (l2[i].startsWith("import ")) { let j = i; while (!l2[j].trimEnd().endsWith(";")) j++; end = j; i = j; }
      else if (l2[i].trim() === "" || /^\s*(\/\/|\/\*|\*)/.test(l2[i])) continue;
      else break;
    }
    l2.splice(end + 1, 0, "", "const testApp = useAppContext();");
    out = l2.join("\n");
  }
  const left = (out.match(/getAppContext\(\)/g) ?? []).length;
  if (needsApp.size) kinds.add("helpers");
  console.log(`${path.basename(file)} edits=${edits.length} manual=${manual.length} left=${left} kinds=${[...kinds].join(",") || "-"}`);
  if (!dry && !manual.length) fs.writeFileSync(file, out);
}
