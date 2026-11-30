const ts = require("/vercel/sandbox/repos/junior/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript");
const fs = require("fs");
for (const file of process.argv.slice(2)) {
  const src = fs.readFileSync(file, "utf8");
  if (!/testApp\(\)/.test(src)) continue;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (n) => {
    let name, fn;
    if (ts.isFunctionDeclaration(n) && n.name) { name = n.name.text; fn = n; }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) { name = n.name.text; fn = n.initializer; }
    if (fn && /\b(createApp|installTestAppContext|installFreshAppContext|useConfig|patchConfig)\(/.test(fn.getText(sf))) {
      const l = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      console.log(`${file}:${l} ${name}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
