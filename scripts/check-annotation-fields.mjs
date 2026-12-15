import fs from "node:fs";
import path from "node:path";

const BASELINE = "scripts/annotation-fields-baseline.json";
const SCHEMA = "packages/junior/src/db/schema/thread-annotations.ts";
const TABLE = "junior_conversation_annotations";
const SAVED_SCHEMAS = [
  {
    entry: "object",
    file: "packages/junior-plugin-api/src/object-annotations.ts",
    start: "export const savedObjectAnnotationSchema = z",
  },
  {
    entry: "resourceLink",
    file: "packages/junior-plugin-api/src/annotations.ts",
    start: "export const resourceLinkAnnotationSchema = z",
  },
];
const DROPPED = new Set([
  "description",
  "displayType",
  "facts",
  "label",
  "sourceUpdatedAt",
  "status",
  "trigger",
  "warning",
]);
const SOURCE_FILE = /\.(?:m?js|tsx?)$/;
const TEST_FILE = /\.test\.(?:m?js|tsx?)$/;
const JSON_READ =
  /(?:annotation_json|[Aa]nnotations\.annotation\})\s*(?:->>?|#>>?\s*'\{|\?)\s*'?([A-Za-z]+)/g;
const FIX =
  "An Annotation stores the object's subject, the title, and the link. Read the label and the state from the plugin's live card (design/annotations.md).";

export function schemaColumns(source) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.trim() === `"${TABLE}",`);
  if (start === -1) return undefined;
  const column = /^ {4}[A-Za-z0-9]+: [A-Za-z0-9]+\("([a-z0-9_]+)"/;
  const columns = [];
  for (const line of lines.slice(start + 2)) {
    if (line.startsWith("  }")) break;
    const match = column.exec(line);
    if (match) columns.push(match[1]);
  }
  return columns;
}

export function objectKeys(source, start) {
  const lines = source.split("\n");
  const from = lines.findIndex((line) => line.startsWith(start));
  if (from === -1) return undefined;
  const keys = [];
  for (const line of lines.slice(from + 1)) {
    if (/^ {2}\}\)/.test(line)) break;
    const match = /^ {4}([A-Za-z0-9_]+):/.exec(line);
    if (match) keys.push(match[1]);
  }
  return keys;
}

export function droppedReads(filePath, source) {
  return [...source.matchAll(JSON_READ)]
    .filter((match) => DROPPED.has(match[1]))
    .map((match) => {
      const line = source.slice(0, match.index).split("\n").length;
      return `${filePath}:${line}: reads "${match[1]}" from the stored Annotation JSON. ${FIX}`;
    });
}

export function compareFields(where, fields, allowed) {
  if (!fields) return [`${where}: the check cannot find these fields.`];
  const errors = fields
    .filter((field) => !allowed.includes(field))
    .map((field) => `${where}: "${field}" is not in ${BASELINE}. ${FIX}`);
  for (const field of allowed) {
    if (!fields.includes(field)) {
      errors.push(
        `${where}: "${field}" is gone. Remove it from ${BASELINE}, so the list shrinks.`,
      );
    }
  }
  return errors;
}

export function run({ root, files }) {
  const read = (filePath) => fs.readFileSync(path.join(root, filePath), "utf8");
  const baseline = JSON.parse(read(BASELINE));
  return [
    ...compareFields(
      `${SCHEMA} ${TABLE}`,
      schemaColumns(read(SCHEMA)),
      baseline.columns,
    ),
    ...SAVED_SCHEMAS.flatMap(({ entry, file, start }) =>
      compareFields(
        `${file} ${start.split(" ")[2]}`,
        objectKeys(read(file), start),
        baseline[entry],
      ),
    ),
    ...files
      .filter(
        (filePath) =>
          /^packages\/[^/]+\/src\//.test(filePath) &&
          SOURCE_FILE.test(filePath) &&
          !TEST_FILE.test(filePath),
      )
      .flatMap((filePath) => droppedReads(filePath, read(filePath))),
  ];
}
