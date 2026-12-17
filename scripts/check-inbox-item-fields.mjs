import fs from "node:fs";
import path from "node:path";

const BASELINE = "scripts/inbox-item-fields-baseline.json";
const SCHEMA = "packages/junior/src/db/schema/inbox-items.ts";
const PAYLOAD_SCHEMA = "packages/junior/src/inbox/schema.ts";
const TABLE = "junior_inbox_items";
const FIX =
  "An Inbox item stores only fields that every item uses, and its subject { kind, id }. Read a field that one subject kind uses, such as a state, a title, or a provider id, from the subject (design/inbox.md).";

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

function objectKeys(lines, start, indent) {
  const from = lines.findIndex((line) => line.startsWith(start));
  if (from === -1) return undefined;
  const key = new RegExp(`^ {${indent}}([A-Za-z0-9_]+):`);
  const end = new RegExp(`^ {${indent - 2}}\\}\\)`);
  const keys = [];
  for (const line of lines.slice(from + 1)) {
    if (end.test(line)) break;
    const match = key.exec(line);
    if (match) keys.push(match[1]);
  }
  return keys;
}

export function payloadFields(source) {
  const lines = source.split("\n");
  return {
    payload: objectKeys(lines, "export const inboxItemSchema = z", 4),
    subject: objectKeys(lines, "    subject: z", 8),
  };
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

export function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE), "utf8"),
  );
  const fields = payloadFields(
    fs.readFileSync(path.join(root, PAYLOAD_SCHEMA), "utf8"),
  );
  return [
    ...compareFields(
      `${SCHEMA} ${TABLE}`,
      schemaColumns(fs.readFileSync(path.join(root, SCHEMA), "utf8")),
      baseline.columns,
    ),
    ...compareFields(
      `${PAYLOAD_SCHEMA} inboxItemSchema`,
      fields.payload,
      baseline.payload,
    ),
    ...compareFields(
      `${PAYLOAD_SCHEMA} inboxItemSchema.subject`,
      fields.subject,
      baseline.subject,
    ),
  ];
}
