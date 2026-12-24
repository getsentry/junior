import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";

const TOOL_CONSTRUCTORS = new Set(["definePluginTool", "tool", "zodTool"]);
const DEFINITION_DECLARERS = new Set(["zodToolDefinition"]);
const CHECKED_CALL_NAME = new RegExp(
  `\\b(?:${[...TOOL_CONSTRUCTORS, ...DEFINITION_DECLARERS].join("|")})\\b`,
);
const REQUIRED_HINTS = [
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
  "readOnlyHint",
];

const OPERATION_HINTS = REQUIRED_HINTS.filter(
  (hint) => hint !== "openWorldHint",
);

function propertyName(property, sourceFile) {
  if (!property.name) {
    return undefined;
  }
  if (
    ts.isIdentifier(property.name) ||
    ts.isStringLiteral(property.name) ||
    ts.isNumericLiteral(property.name)
  ) {
    return property.name.text;
  }
  return property.name.getText(sourceFile);
}

function namesDefinition(expression, sourceFile) {
  return /definitions?\b/i.test(expression.getText(sourceFile));
}

function annotationErrors(call, sourceFile, filePath) {
  const line =
    sourceFile.getLineAndCharacterOfPosition(call.getStart(sourceFile)).line +
    1;
  const prefix = `${filePath}:${line}`;
  const definition = call.arguments[0];
  const builtFromDefinition = call.expression.text === "zodTool";
  if (
    builtFromDefinition &&
    definition &&
    !ts.isObjectLiteralExpression(definition) &&
    namesDefinition(definition, sourceFile)
  ) {
    return [];
  }
  if (!definition || !ts.isObjectLiteralExpression(definition)) {
    return [`${prefix}: repo tool definition must use an object literal`];
  }

  const annotationsProperty = definition.properties.find(
    (property) => propertyName(property, sourceFile) === "annotations",
  );
  if (
    builtFromDefinition &&
    !annotationsProperty &&
    definition.properties.some(
      (property) =>
        ts.isSpreadAssignment(property) &&
        namesDefinition(property.expression, sourceFile),
    )
  ) {
    return [];
  }
  if (
    !annotationsProperty ||
    !ts.isPropertyAssignment(annotationsProperty) ||
    !ts.isObjectLiteralExpression(annotationsProperty.initializer)
  ) {
    return [
      `${prefix}: repo tool must declare annotations with ${REQUIRED_HINTS.join(", ")}`,
    ];
  }

  const values = new Map();
  for (const property of annotationsProperty.initializer.properties) {
    if (
      ts.isSpreadAssignment(property) &&
      /\boperation\.annotations$/.test(property.expression.getText(sourceFile))
    ) {
      for (const hint of OPERATION_HINTS) values.set(hint, undefined);
      continue;
    }
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const name = propertyName(property, sourceFile);
    if (!name || !REQUIRED_HINTS.includes(name)) {
      continue;
    }
    if (
      property.initializer.kind !== ts.SyntaxKind.TrueKeyword &&
      property.initializer.kind !== ts.SyntaxKind.FalseKeyword
    ) {
      values.set(name, "non-boolean");
      continue;
    }
    values.set(name, property.initializer.kind === ts.SyntaxKind.TrueKeyword);
  }

  const errors = [];
  const missing = REQUIRED_HINTS.filter((hint) => !values.has(hint));
  if (missing.length > 0) {
    errors.push(
      `${prefix}: repo tool annotations missing ${missing.join(", ")}`,
    );
  }
  const nonBoolean = REQUIRED_HINTS.filter(
    (hint) => values.get(hint) === "non-boolean",
  );
  if (nonBoolean.length > 0) {
    errors.push(
      `${prefix}: repo tool annotations must use boolean literals for ${nonBoolean.join(", ")}`,
    );
  }
  if (
    values.get("readOnlyHint") === true &&
    values.get("destructiveHint") === true
  ) {
    errors.push(
      `${prefix}: read-only tools cannot declare destructiveHint: true`,
    );
  }
  return errors;
}

export function checkToolAnnotationSource(source, filePath = "tool.ts") {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const errors = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (TOOL_CONSTRUCTORS.has(node.expression.text) ||
        DEFINITION_DECLARERS.has(node.expression.text))
    ) {
      errors.push(...annotationErrors(node, sourceFile, filePath));
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return errors;
}

async function sourceFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFiles(entryPath)));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push(entryPath);
    }
  }
  return files;
}

const DEFINITION_FIELDS = new Set(["description", "inputSchema"]);
const INLINE_DEFINITION_CONSTRUCTORS = new Set(["zodTool"]);
const EXPOSURE_BUILT_TOOL_NAMES = ["codemode", "searchTools"];
const TOOL_TABLE_CALL = /\btoolTable\b/;

export function toolTableSlots(source, filePath = "tool-table.ts") {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const slots = [];
  function visit(node) {
    if (isCallOf(node, "toolTable")) {
      const [table] = node.arguments;
      if (table && ts.isObjectLiteralExpression(table)) {
        for (const property of table.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const key = propertyName(property, sourceFile);
          const entry = property.initializer;
          const runBuilt = isCallOf(entry, "runBuiltTool");
          slots.push({
            key,
            name: (runBuilt && ruleName(entry, sourceFile)) || key,
            runBuilt,
          });
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return slots;
}

function isCallOf(node, name) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name
  );
}

function ruleName(call, sourceFile) {
  const rules = call.arguments[1];
  if (!rules || !ts.isObjectLiteralExpression(rules)) return undefined;
  const name = rules.properties
    .filter(ts.isPropertyAssignment)
    .find((property) => propertyName(property, sourceFile) === "name");
  return name && ts.isStringLiteral(name.initializer)
    ? name.initializer.text
    : undefined;
}

export function duplicateSlotErrors(slots) {
  const seen = new Set();
  const errors = [];
  for (const { filePath, key } of slots) {
    if (seen.has(key)) {
      errors.push(`${filePath}: another tool table already has ${key}`);
    }
    seen.add(key);
  }
  return errors;
}

function runBuiltTag(node) {
  for (let current = node; current; current = current.parent) {
    for (const tag of ts.getJSDocTags(current)) {
      if (tag.tagName.text !== "runBuilt") continue;
      const comment =
        typeof tag.comment === "string"
          ? tag.comment
          : (tag.comment ?? []).map((part) => part.text).join("");
      return comment.trim().split(/\s+/)[0] ?? "";
    }
  }
  return undefined;
}

export function checkToolDefinitionSource(
  source,
  filePath = "tool.ts",
  runBuiltNames = new Set(),
) {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const errors = [];

  function visit(node) {
    const definition = node.arguments?.[0];
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      INLINE_DEFINITION_CONSTRUCTORS.has(node.expression.text) &&
      definition &&
      ts.isObjectLiteralExpression(definition)
    ) {
      const inline = definition.properties
        .map((property) => propertyName(property, sourceFile))
        .filter((name) => DEFINITION_FIELDS.has(name));
      if (inline.length > 0) {
        const line =
          sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
            .line + 1;
        const prefix = `${filePath}:${line}`;
        const tool = runBuiltTag(node);
        if (tool === undefined) {
          errors.push(
            `${prefix}: ${inline.join(", ")} must come from the static tool registry; a run-built tool factory needs @runBuilt <tool>`,
          );
        } else if (!runBuiltNames.has(tool)) {
          errors.push(
            `${prefix}: @runBuilt ${tool || "(none)"} is not a run-built tool`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return errors;
}

async function packageSources(repoRoot) {
  const packagesRoot = path.join(repoRoot, "packages");
  const packageEntries = await fs.readdir(packagesRoot, {
    withFileTypes: true,
  });
  const sources = [];
  for (const packageEntry of packageEntries) {
    if (!packageEntry.isDirectory()) {
      continue;
    }
    const sourceRoot = path.join(packagesRoot, packageEntry.name, "src");
    try {
      for (const file of await sourceFiles(sourceRoot)) {
        sources.push({
          filePath: path.relative(repoRoot, file),
          source: await fs.readFile(file, "utf8"),
        });
      }
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }
  }
  return sources;
}

export async function checkRepoToolAnnotations(repoRoot) {
  const sources = await packageSources(repoRoot);
  const slots = sources
    .filter(({ source }) => TOOL_TABLE_CALL.test(source))
    .flatMap(({ filePath, source }) =>
      toolTableSlots(source, filePath).map((slot) => ({ ...slot, filePath })),
    );
  const runBuiltNames = new Set([
    ...slots.filter(({ runBuilt }) => runBuilt).map(({ name }) => name),
    ...EXPOSURE_BUILT_TOOL_NAMES,
  ]);
  return [
    ...duplicateSlotErrors(slots),
    ...sources
      .filter(({ source }) => CHECKED_CALL_NAME.test(source))
      .flatMap(({ filePath, source }) => [
        ...checkToolAnnotationSource(source, filePath),
        ...checkToolDefinitionSource(source, filePath, runBuiltNames),
      ]),
  ];
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const repoRoot = path.resolve(path.dirname(scriptPath), "../../..");
  const errors = await checkRepoToolAnnotations(repoRoot);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
