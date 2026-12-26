import fs from "node:fs";
import path from "node:path";

import { compareFields, schemaColumns } from "./lib/schema-fields.mjs";

const BASELINE = "scripts/inbox-item-fields-baseline.json";
const SCHEMA = "packages/junior/src/db/schema/inbox-items.ts";
const PAYLOAD_SCHEMA = "packages/junior/src/inbox/schema.ts";
const TABLE = "junior_inbox_items";
const FIX =
  "An Inbox item stores only fields that every item uses, and its subject { kind, id }. Read a field that one subject kind uses, such as a state, a title, or a provider id, from the subject (design/inbox.md).";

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

export function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE), "utf8"),
  );
  const fields = payloadFields(
    fs.readFileSync(path.join(root, PAYLOAD_SCHEMA), "utf8"),
  );
  return [
    ...compareFields({
      allowed: baseline.columns,
      baseline: BASELINE,
      fields: schemaColumns(
        fs.readFileSync(path.join(root, SCHEMA), "utf8"),
        TABLE,
      ),
      fix: FIX,
      where: `${SCHEMA} ${TABLE}`,
    }),
    ...compareFields({
      allowed: baseline.payload,
      baseline: BASELINE,
      fields: fields.payload,
      fix: FIX,
      where: `${PAYLOAD_SCHEMA} inboxItemSchema`,
    }),
    ...compareFields({
      allowed: baseline.subject,
      baseline: BASELINE,
      fields: fields.subject,
      fix: FIX,
      where: `${PAYLOAD_SCHEMA} inboxItemSchema.subject`,
    }),
  ];
}
