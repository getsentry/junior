import * as z from "zod";

const rowFields = {
  conversationId: z.string().min(1).optional(),
  inboxItemId: z.string().min(1).optional(),
};

function namesRow(row: { conversationId?: string; inboxItemId?: string }) {
  return row.conversationId !== undefined || row.inboxItemId !== undefined;
}

const rowMessage = { message: "Set conversationId, inboxItemId, or both." };

export const inboxSnoozeSubjectSchema = z
  .object(rowFields)
  .strict()
  .refine(namesRow, rowMessage);

export const inboxSnoozeTriggerSchema = z
  .object({
    eventType: z.string().min(1),
    outcome: z.enum(["wake", "resolve"]),
    resourceUrl: z.string().url().max(2000).optional(),
  })
  .strict();

export const inboxSnoozeResourceSchema = z
  .object({
    events: z.array(z.string().min(1)).min(1),
    namespace: z.string().min(1),
    phrases: z.record(z.string().min(1), z.string().min(1)),
    resourceType: z.string().min(1),
  })
  .strict();

export const inboxSnoozeResourceQuerySchema = z
  .object({ url: z.string().url().max(2000) })
  .strict();

export const INBOX_SNOOZE_MAX_TRIGGERS = 30;

const snoozeUntil = {
  triggers: z
    .array(inboxSnoozeTriggerSchema)
    .min(1)
    .max(INBOX_SNOOZE_MAX_TRIGGERS)
    .optional(),
  untilClosed: z.literal(true).optional(),
  wakeAt: z.string().datetime().optional(),
};

export const inboxSnoozeCreateSchema = z
  .object({ ...rowFields, ...snoozeUntil })
  .strict()
  .refine(namesRow, rowMessage)
  .refine(
    (body) =>
      (body.untilClosed === true) !==
      (body.wakeAt !== undefined || body.triggers !== undefined),
    { message: "Set wakeAt, triggers, or both, or set untilClosed alone." },
  );

export const inboxSnoozeSchema = z
  .object({ inboxItemIds: z.array(z.string().min(1)).min(1) })
  .strict();

export const inboxSnoozeWakeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("time") }).strict(),
  z
    .object({
      eventType: z.string().min(1),
      kind: z.literal("event"),
      phrase: z.string().min(1).optional(),
      resource: z.string().min(1),
    })
    .strict(),
]);

export const inboxViewerSnoozeSchema = z
  .object({
    events: z
      .array(
        z
          .object({
            eventType: z.string().min(1),
            outcome: z.enum(["wake", "resolve"]),
            phrase: z.string().min(1).optional(),
            resource: z.string().min(1),
          })
          .strict(),
      )
      .min(1)
      .optional(),
    snoozedAt: z.string().datetime(),
    untilClosed: z.literal(true).optional(),
    untilSetTime: z.literal(true).optional(),
    wakeAt: z.string().datetime().optional(),
  })
  .strict();

export const inboxSnoozeWakesClearSchema = z
  .object({ inboxItemIds: z.array(z.string().min(1)).min(1).max(100) })
  .strict();

export type InboxSnoozeCreateBody = z.input<typeof inboxSnoozeCreateSchema>;
export type InboxSnoozeSubjectBody = z.input<typeof inboxSnoozeSubjectSchema>;
export type InboxSnoozeTrigger = z.output<typeof inboxSnoozeTriggerSchema>;
export type InboxSnoozeResource = z.output<typeof inboxSnoozeResourceSchema>;
export type InboxSnoozeWake = z.output<typeof inboxSnoozeWakeSchema>;
export type InboxViewerSnooze = z.output<typeof inboxViewerSnoozeSchema>;
