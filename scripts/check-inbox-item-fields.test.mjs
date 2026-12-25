import assert from "node:assert/strict";
import test from "node:test";
import { payloadFields } from "./check-inbox-item-fields.mjs";

const SOURCE = `export const inboxItemSchema = z
  .object({
    id: z.string().min(1),
    subject: z
      .object({
        id: z.string().min(1),
        kind: z.string().min(1),
      })
      .strict(),
    title: z.string().min(1),
  })
  .strict();
`;

test("reads the payload and subject fields", () => {
  assert.deepEqual(payloadFields(SOURCE), {
    payload: ["id", "subject", "title"],
    subject: ["id", "kind"],
  });
});
