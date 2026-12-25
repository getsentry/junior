import assert from "node:assert/strict";
import test from "node:test";
import { compareFields, schemaColumns } from "./schema-fields.mjs";

test("reads the columns of one table in the schema source", () => {
  const source = `export const juniorInboxItems = pgTable(
  "junior_inbox_items",
  {
    id: text("id").primaryKey(),
    subjectKind: text("subject_kind").notNull(),
    closedByUserId: text("closed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [index("x").on(table.id)],
);`;
  assert.deepEqual(schemaColumns(source, "junior_inbox_items"), [
    "id",
    "subject_kind",
    "closed_by_user_id",
  ]);
});

test("reports a new field and a stale baseline entry", () => {
  const errors = compareFields({
    allowed: ["key", "label"],
    baseline: "baseline.json",
    fields: ["key", "status"],
    fix: "Read the live card.",
    where: "junior_thread_annotations",
  });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /"status" is not in baseline\.json\. Read the live/);
  assert.match(errors[1], /"label" is gone/);
});
