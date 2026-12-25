import fs from "node:fs";
import path from "node:path";

import { compareFields, schemaColumns } from "./lib/schema-fields.mjs";

const BASELINE = "scripts/annotation-fields-baseline.json";
const SCHEMA = "packages/junior/src/db/schema/thread-annotations.ts";
const TABLE = "junior_thread_annotations";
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

export function run({ root, files }) {
  const read = (filePath) => fs.readFileSync(path.join(root, filePath), "utf8");
  const baseline = JSON.parse(read(BASELINE));
  return [
    ...compareFields({
      allowed: baseline.columns,
      baseline: BASELINE,
      fields: schemaColumns(read(SCHEMA), TABLE),
      fix: FIX,
      where: `${SCHEMA} ${TABLE}`,
    }),
    ...SAVED_SCHEMAS.flatMap(({ entry, file, start }) =>
      compareFields({
        allowed: baseline[entry],
        baseline: BASELINE,
        fields: objectKeys(read(file), start),
        fix: FIX,
        where: `${file} ${start.split(" ")[2]}`,
      }),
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
