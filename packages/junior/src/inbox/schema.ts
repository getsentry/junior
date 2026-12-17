import * as z from "zod";
import {
  PLUGIN_INBOX_ACTION_ICONS,
  objectTypeSchema,
  ownedObjectAnnotationSchema,
} from "@sentry/junior-plugin-api";
import {
  inboxItemNoticeRequestSchema,
  inboxItemRequestSchema,
} from "@/inbox/request";
import { actorIdentitySchema } from "../threads/schema/thread";
import {
  inboxSnoozeResourceSchema,
  inboxSnoozeWakeSchema,
  inboxViewerSnoozeSchema,
} from "./snoozes/schema";

export const inboxItemAnswerSchema = z
  .object({
    other: z.string().max(4000).optional(),
    requestId: z.string().min(1),
    values: z.record(z.string(), z.array(z.string().max(4000)).max(20)),
  })
  .strict();

export const personSchema = z
  .object({
    avatarUrl: z.string().min(1).optional(),
    displayName: z.string().min(1).optional(),
    email: z.string().min(1),
    userId: z.string().min(1),
  })
  .strict();

export const inboxItemSchema = z
  .object({
    addedByLabel: z.string().min(1).optional(),
    addedByTurnId: z.string().min(1).optional(),
    answer: inboxItemAnswerSchema.optional(),
    answeredBy: personSchema.optional(),
    assignedToEveryone: z.boolean(),
    assignees: z.array(personSchema),
    automationId: z.string().min(1).optional(),
    body: z.string(),
    canAct: z.boolean(),
    canAnswer: z.boolean(),
    canTake: z.boolean(),
    closeAction: z.string().min(1).optional(),
    closeReason: z.string().min(1).optional(),
    closedAt: z.string().datetime().optional(),
    closedBy: personSchema.optional(),
    threadIds: z.array(z.string().min(1)),
    createdAt: z.string().datetime(),
    snoozedByViewer: inboxViewerSnoozeSchema.optional(),
    needsViewer: z.boolean(),
    id: z.string().min(1),
    kind: z.enum(["notice", "action"]),
    mentions: z.array(actorIdentitySchema).optional(),
    owner: z
      .object({
        id: z.string().min(1),
        kind: z.enum(["conversation", "automation"]),
      })
      .strict(),
    related: z
      .object({
        threadIds: z.array(z.string().min(1)),
        items: z.array(
          z
            .object({ id: z.string().min(1), title: z.string().min(1) })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    request: z
      .union([inboxItemRequestSchema, inboxItemNoticeRequestSchema])
      .optional(),
    rootThreadId: z.string().min(1).optional(),
    status: z.enum(["open", "done", "dismissed"]),
    subject: z
      .object({
        id: z.string().min(1),
        kind: z.string().min(1),
        actions: z
          .array(
            z
              .object({
                icon: z.enum(PLUGIN_INBOX_ACTION_ICONS).optional(),
                id: z.string().min(1),
                label: z.string().min(1),
              })
              .strict(),
          )
          .optional(),
        ask: z.string().min(1).optional(),
        label: z.string().min(1).optional(),
        object: ownedObjectAnnotationSchema.optional(),
        objectType: objectTypeSchema.optional(),
        resource: inboxSnoozeResourceSchema.optional(),
        url: z.string().min(1).optional(),
      })
      .strict(),
    title: z.string().min(1),
    todoId: z.number().int().positive().optional(),
    updatedAt: z.string().datetime(),
    visibility: z.enum(["public", "private"]),
    wake: inboxSnoozeWakeSchema.optional(),
  })
  .strict();

export type InboxItemPayload = z.output<typeof inboxItemSchema>;
export type { InboxItemChangeRecord } from "@/inbox/change-record";

export const inboxItemListQuerySchema = z
  .object({
    threadId: z
      .string()
      .min(1)
      .optional()
      .describe("List only the items linked to this conversation."),
    cursor: z
      .string()
      .min(1)
      .max(1_000)
      .optional()
      .describe("`nextCursor` from the page before."),
    for: z
      .enum(["viewer"])
      .optional()
      .describe(
        "`viewer` drops the items assigned only to other people. It keeps items for you, for Everyone, or for no one.",
      ),
    owner: z
      .enum(["automation"])
      .optional()
      .describe("`automation` lists only Automation alerts."),
    snoozed: z
      .enum(["true"])
      .optional()
      .describe(
        "`true` lists only the open items in Inbox rows that you snoozed. Without it, `for=viewer` hides them.",
      ),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .describe("Open items per page, up to 100."),
    include: z
      .enum(["archived"])
      .optional()
      .describe(
        "`archived` also lists the newest done and dismissed items, with the first page.",
      ),
    q: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Words to find in the title or body."),
    sort: z
      .enum(["waiting"])
      .optional()
      .describe(
        "`waiting` lists the open items that wait on you first, then the rest, newest first in each group. By default open items page oldest first. A closed list ignores it.",
      ),
    status: z
      .string()
      .default("open")
      .describe(
        "`open` (the default), or closed statuses, comma separated, such as `done,dismissed`. Closed items page newest closed first.",
      )
      .transform((value) => [...new Set(value.split(","))])
      .pipe(
        z
          .array(z.enum(["open", "done", "dismissed"]))
          .refine(
            (statuses) => !statuses.includes("open") || statuses.length === 1,
            "List open items on their own.",
          ),
      ),
  })
  .strict();

export const inboxItemListSchema = z
  .object({
    items: z.array(inboxItemSchema),
    moreArchived: z.boolean().optional(),
    nextCursor: z.string().min(1).optional(),
  })
  .strict();

export const inboxItemCountQuerySchema = z
  .object({
    include: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.enum(["automations", "snoozed"]))),
  })
  .strict();

export const inboxItemCountSchema = z
  .object({
    automations: z.number().int().nonnegative().optional(),
    codeChanges: z.number().int().nonnegative(),
    decisions: z.number().int().nonnegative(),
    needsViewer: z.number().int().nonnegative(),
    snoozed: z.number().int().nonnegative(),
    todos: z.number().int().nonnegative(),
  })
  .strict();

const inboxItemWaitingThreadSchema = z
  .object({
    threadId: z.string().min(1),
    items: z
      .array(
        z
          .object({
            plugin: z.string().min(1).optional(),
            title: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
    waitingSince: z.string().datetime(),
  })
  .strict();

export const inboxItemWaitingThreadsSchema = z
  .object({
    threads: z.array(inboxItemWaitingThreadSchema),
  })
  .strict();

export const inboxItemParamsSchema = z
  .object({
    id: z.string().min(1).describe("Inbox item id from searchInboxItems."),
  })
  .strict();

export const inboxItemActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("take") }).strict(),
  z.object({ action: z.literal("dismiss") }).strict(),
  z
    .object({
      action: z.literal("done"),
      kindAction: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("submit"),
      answer: inboxItemAnswerSchema.omit({ requestId: true }),
    })
    .strict(),
]);

export type InboxItemActionBody = z.output<typeof inboxItemActionSchema>;

export const inboxItemActInputSchema = inboxItemParamsSchema
  .extend({
    action: z
      .enum(["take", "dismiss", "done", "submit"])
      .describe(
        "take assigns the item to you. dismiss closes it, or takes only you off it, without a decision. done closes a To-do, or takes a kindAction of the item's subject. submit sends the answer to a question.",
      ),
    answer: inboxItemAnswerSchema
      .omit({ requestId: true })
      .optional()
      .describe(
        "Only with submit: the picked choices of each question by its id, and optional notes in other.",
      ),
    kindAction: z
      .string()
      .min(1)
      .optional()
      .describe("Only with done: the id of one of the subject's actions."),
  })
  .superRefine(({ action, answer, kindAction }, context) => {
    const body = {
      action,
      ...(answer ? { answer } : undefined),
      ...(kindAction ? { kindAction } : undefined),
    };
    if (!inboxItemActionSchema.safeParse(body).success) {
      context.addIssue({
        code: "custom",
        message: "submit needs an answer, and only done takes a kindAction.",
      });
    }
  });
