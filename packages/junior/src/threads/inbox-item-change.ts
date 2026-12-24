import * as z from "zod";

export const inboxItemChangeRecordSchema = z
  .object({
    kind: z.enum(["submitted", "dismissed", "taken"]),
    reviewItemId: z.string().min(1),
  })
  .strict();

export type InboxItemChangeRecord = z.output<
  typeof inboxItemChangeRecordSchema
>;
