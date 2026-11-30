const ts = require('/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript');
const path = require('path'); const fs = require('fs');
const pkg = process.argv[2]; const targets = JSON.parse(process.argv[3]);
const BANNED = new RegExp('^(installed|getAppContext|installAppContext|getChatConfig|installChatConfig|botConfig|getSqlExecutor|getDb|getConversationStore|getConversationEventStore|getConversationMessageSearchStore|getTurnLifecycle|getStateAdapter|getConnectedStateContext|getDefaultRedisStateAdapterFor|getQueueProvider|getVercelConversationWorkQueue|getSandboxProvider|getAttachmentStorage|getProductionSlackAdapter|SERVICE_INSTANCE_ID|getPlugins|getRegistrations|getEventCatalog|getSlackBotToken|getSlackSigningSecret|getSlackClientId|getSlackClientSecret|getSlackReactionConfig|getRuntimeMetadata|getConfigDefaults|isExperimentalFeatureEnabled|isEventEmbeddingsEnabled|isVisionEnabled|isWorkloadIdentityProvider|shouldEmitDevAgentTrace|dockerSandboxExtraCaFile|memoryRegistration|getConversationContextCompactionTriggerTokens|defaultTimezone)$');
const files = [];
(function walk(d){ for (const e of fs.readdirSync(d,{withFileTypes:true})) { const p=path.join(d,e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);} })(path.join(pkg,'src'));
const program = ts.createProgram(files, { baseUrl: pkg, paths: {'@/*':['src/*']}, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, noEmit: true, jsx: ts.JsxEmit.ReactJSX, strict: true });
const checker = program.getTypeChecker();
const srcRoot = path.join(pkg,'src') + path.sep;
const rel = (sf, pos) => { const {line} = sf.getLineAndCharacterOfPosition(pos); return path.relative(pkg, sf.fileName) + ':' + (line+1); };
const moduleLevel = (decl) => ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent) && ts.isVariableStatement(decl.parent.parent) && ts.isSourceFile(decl.parent.parent.parent);
for (const t of targets) {
  const sf = program.getSourceFile(path.join(pkg, t.file));
  let root; ts.forEachChild(sf, n => { if (ts.isFunctionDeclaration(n) && n.name && n.name.text === t.name) root = n; });
  if (!root) { console.log(JSON.stringify({name:t.name, error:'not found'})); continue; }
  const visited = new Set(); const hits = []; const via = new Map(); let cur = null; const stateConsts = []; let count = 0;
  const nm = (x) => { const k = x && (x.name && x.name.getText ? x.name.getText() : (x.parent && x.parent.name && x.parent.name.getText ? x.parent.name.getText() : '?')); return k + '@' + rel(x.getSourceFile(), x.getStart()); };
  const chain = (x) => { const out=[]; while (x && out.length < 12) { out.push(nm(x)); x = via.get(x); } return out.join(' <= '); };
  const visit = (node) => {
    if (visited.has(node)) return; visited.add(node); count++; const prev = cur; cur = node;
    const inner = (n) => {
      if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isImportDeclaration(n)) return;
      if (ts.isIdentifier(n)) {
        const sfn = n.getSourceFile();
        if (BANNED.test(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n && false)) {
          // count only references that resolve to a src declaration
        }
        let sym = checker.getSymbolAtLocation(n);
        if (sym && (sym.flags & ts.SymbolFlags.Alias)) { try { sym = checker.getAliasedSymbol(sym); } catch {} }
        for (const d of (sym && sym.declarations) || []) {
          const dsf = d.getSourceFile();
          if (!dsf.fileName.startsWith(srcRoot)) continue;
          const dname = d.name && ts.isIdentifier(d.name) ? d.name.text : '';
          if (BANNED.test(dname)) hits.push(`${dname} at ${rel(sfn, n.getStart())} <= ${chain(cur)}`);
          if (moduleLevel(d)) {
            const flags = d.parent.flags;
            if (!(flags & ts.NodeFlags.Const)) hits.push(`module let/var ${dname} (${rel(dsf, d.getStart())}) at ${rel(sfn, n.getStart())}`);
            else if (d.initializer && (ts.isArrayLiteralExpression(d.initializer) || (ts.isNewExpression(d.initializer) && /^(Map|Set|WeakMap|WeakSet)$/.test(d.initializer.expression.getText())))) stateConsts.push(`${dname} (${rel(dsf, d.getStart())})`);
            if (d.initializer) { if (!via.has(d.initializer)) via.set(d.initializer, cur); visit(d.initializer); }
          } else if (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || ts.isClassDeclaration(d) || ts.isConstructorDeclaration(d) || ts.isGetAccessor(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d) || ts.isShorthandPropertyAssignment(d)) {
            if (!via.has(d)) via.set(d, cur); visit(d);
          }
        }
      }
      ts.forEachChild(n, inner);
    };
    ts.forEachChild(node, inner);
    cur = prev;
  };
  visit(root);
  const p = root.parameters.map(p => p.getText().replace(/\s+/g,' ')).join(', ');
  console.log(JSON.stringify({ name: t.name, sig: rel(sf, root.name.getStart()), params: p, reached: count, hits: [...new Set(hits)], stateConsts: [...new Set(stateConsts)] }));
}
