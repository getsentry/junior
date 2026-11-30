// node addhook.cjs <file>...: give an integration test file its own
// useAppContext() after its imports, now that the setup file installs none.
const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs"), path = require("path");
for (const file of process.argv.slice(2)) {
  let src = fs.readFileSync(file, "utf8");
  if (/\buseAppContext\(/.test(src)) { console.log("SKIP", file); continue; }
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let rel = path.relative(path.dirname(file), "tests/fixtures/app-context");
  if (!rel.startsWith(".")) rel = "./" + rel;
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const last = imports[imports.length - 1];
  const existing = imports.find((d) => d.moduleSpecifier.text === rel && d.importClause && !d.importClause.isTypeOnly && d.importClause.namedBindings && ts.isNamedImports(d.importClause.namedBindings));
  const edits = [];
  const at = last ? last.getEnd() : 0;
  edits.push({ pos: at, end: at, text: "\n\nuseAppContext();" });
  if (existing) {
    const nb = existing.importClause.namedBindings;
    const lastEl = nb.elements[nb.elements.length - 1];
    edits.push({ pos: lastEl.getEnd(), end: lastEl.getEnd(), text: ", useAppContext" });
  } else {
    edits.push({ pos: at, end: at, text: `\nimport { useAppContext } from "${rel}";` });
  }
  edits.sort((a, b) => b.pos - a.pos || (a.text.startsWith("\n\nuse") ? -1 : 1));
  for (const e of edits) src = src.slice(0, e.pos) + e.text + src.slice(e.end);
  fs.writeFileSync(file, src);
  console.log("OK", file);
}
