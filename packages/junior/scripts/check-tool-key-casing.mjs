import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createToolSourceIndex,
  readRepoToolSources,
} from "./tool-schema-ast.mjs";

const SCHEMA_PROPERTIES = ["inputSchema", "outputSchema"];
const SNAKE_CASE_KEY = /^[a-z0-9_]+$/;
const ALLOWED_KEYS = new Set([
  "objectAnnotations",
  "objectCards",
  "removedCards",
]);

const ALLOWED_QUESTION_KEYS = new Set(["multiSelect"]);
const QUESTION_TOOL_FILES = new Set([
  "packages/junior/src/inbox/tool-support.ts",
]);

export function checkToolKeyCasingSources(files, packageSrcRoots = {}) {
  const index = createToolSourceIndex(files, packageSrcRoots);
  const errors = new Set();
  const onKey = (filePath, property, key) => {
    if (SNAKE_CASE_KEY.test(key) || ALLOWED_KEYS.has(key)) return;
    if (QUESTION_TOOL_FILES.has(filePath) && ALLOWED_QUESTION_KEYS.has(key)) {
      return;
    }
    errors.add(
      `${filePath}:${index.lineOf(filePath, property)}: tool schema key "${key}" must be snake_case`,
    );
  };
  for (const { filePath, properties } of index.toolDefinitions()) {
    for (const name of SCHEMA_PROPERTIES) {
      const schema = properties.get(name);
      if (schema) index.walkSchema(filePath, schema, { onKey });
    }
  }
  return [...errors].sort();
}

export async function checkRepoToolKeyCasing(repoRoot) {
  const { files, packageSrcRoots } = await readRepoToolSources(repoRoot);
  return checkToolKeyCasingSources(files, packageSrcRoots);
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const repoRoot = path.resolve(
    process.argv[2] ?? path.join(path.dirname(scriptPath), "../../.."),
  );
  const errors = await checkRepoToolKeyCasing(repoRoot);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
