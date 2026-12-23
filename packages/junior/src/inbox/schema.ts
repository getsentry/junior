import * as z from "zod";
import {
  PLUGIN_INBOX_ACTION_ICONS,
  objectTypeSchema,
  ownedObjectAnnotationSchema,
} from "@sentry/junior-plugin-api";
import {
  inboxItemNoticeRequestSchema,
  inboxItemRequestSchema,
} from "@/questions/request";
import { actorIdentitySchema } from "@/chat/identities/schema/actor-identity";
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
export type { InboxItemChangeRecord } from "@/threads/inbox-item-change";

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
    .object({ action: z.literal("done"), id: z.string().min(1).optional() })
    .strict(),
  z
    .object({
      action: z.literal("submit"),
      answer: inboxItemAnswerSchema.omit({ requestId: true }),
    })
    .strict(),
]);

export type InboxItemActionBody = z.output<typeof inboxItemActionSchema>;

export const THREAD_QUESTIONS_MAX_IDS = 50;

export const threadQuestionsQuerySchema = z
  .object({
    ids: z
      .string()
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1)).min(1).max(THREAD_QUESTIONS_MAX_IDS)),
  })
  .strict();

export const threadQuestionSchema = z
  .object({
    answer: inboxItemAnswerSchema.optional(),
    assignedToEveryone: z.boolean().optional(),
    canAct: z.boolean().optional(),
    canAnswer: z.boolean().optional(),
    answeredAt: z.string().datetime().optional(),
    answeredBy: personSchema
      .pick({ displayName: true, email: true, userId: true })
      .optional(),
    body: z.string(),
    closedAt: z.string().datetime().optional(),
    createdAt: z.string().datetime(),
    id: z.string().min(1),
    mentions: z.array(actorIdentitySchema).optional(),
    request: z
      .union([inboxItemRequestSchema, inboxItemNoticeRequestSchema])
      .optional(),
    title: z.string(),
    turnId: z.string().min(1).optional(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const threadQuestionsReportSchema = z
  .object({
    threadId: z.string().min(1),
    questions: z.array(threadQuestionSchema),
  })
  .strict();

export type ThreadQuestion = z.infer<typeof threadQuestionSchema>;
export type ThreadQuestionsReport = z.infer<typeof threadQuestionsReportSchema>;
