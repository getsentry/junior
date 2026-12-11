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

/** The answer that a person gave to a question. */
export const inboxItemAnswerSchema = z
  .object({
    other: z.string().max(4000).optional(),
    requestId: z.string().min(1),
    values: z.record(z.string(), z.array(z.string().max(4000)).max(20)),
  })
  .strict();

/** A person that an Inbox item or a question names. */
export const personSchema = z
  .object({
    /** Junior API path of the profile photo. */
    avatarUrl: z.string().min(1).optional(),
    displayName: z.string().min(1).optional(),
    email: z.string().min(1),
    userId: z.string().min(1),
  })
  .strict();

/** One Inbox item as the viewer sees it. */
export const inboxItemSchema = z
  .object({
    /**
     * Names the Conversation that owns the item when it is not
     * `rootThreadId`, such as a child agent's Thread title.
     */
    addedByLabel: z.string().min(1).optional(),
    /** Turn that added the item. Unset for a plugin item. */
    addedByTurnId: z.string().min(1).optional(),
    answer: inboxItemAnswerSchema.optional(),
    /** Who answered. Unset when no known person did. */
    answeredBy: personSchema.optional(),
    /** True for an item for Everyone, also one with no assignees. */
    assignedToEveryone: z.boolean(),
    assignees: z.array(personSchema),
    automationId: z.string().min(1).optional(),
    body: z.string(),
    /** True when the item is for the viewer: theirs, or for Everyone. */
    canAct: z.boolean(),
    /**
     * True when the viewer can answer or dismiss the open item. Anyone who
     * can see a public question can, also when `canAct` is false.
     */
    canAnswer: z.boolean(),
    /** True when `canAct` and the viewer is not already the only assignee. */
    canTake: z.boolean(),
    /** The label of the kind action that closed it, such as Resume. */
    closeAction: z.string().min(1).optional(),
    closeReason: z.string().min(1).optional(),
    closedAt: z.string().datetime().optional(),
    /** Unset for an open item, or when an agent closed it. */
    closedBy: personSchema.optional(),
    threadIds: z.array(z.string().min(1)),
    /** Deprecated: use `threadIds`. */
    conversationIds: z
      .array(z.string().min(1))
      .optional()
      .meta({ deprecated: true }),
    createdAt: z.string().datetime(),
    /**
     * Set when the viewer snoozed the open item, and the snooze has not
     * woken. It stays open for the other people it is for.
     */
    snoozedByViewer: inboxViewerSnoozeSchema.optional(),
    id: z.string().min(1),
    kind: z.enum(["notice", "action"]),
    /** People that the title, body, and question mention. */
    mentions: z.array(actorIdentitySchema).optional(),
    /**
     * What the item belongs to: the Conversation of the agent or plugin
     * that added it, or the Automation of an Automation alert. Its kind
     * decides the item's visibility and where the Inbox stacks it.
     */
    owner: z
      .object({
        id: z.string().min(1),
        kind: z.enum(["conversation", "automation"]),
      })
      .strict(),
    /**
     * Other open work that the viewer can see on the same subject or linked
     * work. Only an open item has it.
     */
    related: z
      .object({
        /** Linked Conversations other than the one that added the item. */
        threadIds: z.array(z.string().min(1)),
        /** Deprecated: use `threadIds`. */
        conversationIds: z
          .array(z.string().min(1))
          .optional()
          .meta({ deprecated: true }),
        /**
         * Open items with the same subject id or URL, or linked to one of
         * those Conversations, newest first.
         */
        items: z.array(
          z
            .object({ id: z.string().min(1), title: z.string().min(1) })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    /**
     * The question and its related links. A notice has only the related
     * links, which say what it is about.
     */
    request: z
      .union([inboxItemRequestSchema, inboxItemNoticeRequestSchema])
      .optional(),
    /**
     * The top of the owner Conversation's tree that the viewer can see. The
     * Inbox stacks items by it. Unset when the owner is not a Conversation,
     * or when the viewer cannot see it, such as a person on the item by a
     * role on the subject; then the payload names no Conversation or Turn.
     */
    rootThreadId: z.string().min(1).optional(),
    /** Deprecated: use `rootThreadId`. */
    rootConversationId: z.string().min(1).optional().meta({ deprecated: true }),
    status: z.enum(["open", "done", "dismissed"]),
    /**
     * What the item is about. `kind` says what the item asks, such as
     * `github:pull_request_review`. The rest comes from the subject when
     * Junior reads the item, never from a copy in the item.
     */
    subject: z
      .object({
        id: z.string().min(1),
        kind: z.string().min(1),
        /**
         * The buttons of a plugin kind, such as Resume. Each one closes the
         * item as done with `{ action: "done", id }`.
         */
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
        /**
         * What an open item asks its assignees, such as `Ready to merge`,
         * from where its plugin stores it. Unset when its kind stores none.
         */
        ask: z.string().min(1).optional(),
        /** The label that a plugin kind registered, such as `Pull request`. */
        label: z.string().min(1).optional(),
        /**
         * The viewer's card of `url`, such as a pull request with its title
         * and state. Unset when no link type claims `url`, the viewer
         * cannot see it, or its provider read failed.
         */
        object: ownedObjectAnnotationSchema.optional(),
        /**
         * The object type of the link type that claims `url`, such as
         * `code_change` for a pull request. Unset when none claims it.
         */
        objectType: objectTypeSchema.optional(),
        /**
         * The Event resource that `url` names, such as a pull request, with
         * the Event types that can wake or resolve a snooze of the item.
         * Unset when no Event source claims it.
         */
        resource: inboxSnoozeResourceSchema.optional(),
        /** The web link of `id`, when `id` is one. */
        url: z.string().min(1).optional(),
      })
      .strict(),
    title: z.string().min(1),
    /**
     * The id of the To-do that the item shows, for a To-do assigned to the
     * viewer. Its owner Conversation holds the To-do. The item takes Done
     * instead of an answer or Dismiss.
     */
    todoId: z.number().int().positive().optional(),
    updatedAt: z.string().datetime(),
    visibility: z.enum(["public", "private"]),
    /**
     * Why the viewer's snooze of the open item woke. Only that viewer sees
     * it, until they open or act on the item.
     */
    wake: inboxSnoozeWakeSchema.optional(),
  })
  .strict();

export type InboxItemPayload = z.output<typeof inboxItemSchema>;
export type { InboxItemChangeRecord } from "@/inbox/change-record";

/**
 * Inbox list filters. The list has the open items that the viewer can
 * see, one page at a time. A search or `include=archived` also finds done and
 * dismissed items, after the open ones. `status` lists closed items instead,
 * with the same visibility.
 */
export const inboxItemListQuerySchema = z
  .object({
    threadId: z
      .string()
      .min(1)
      .optional()
      .describe("List only the items linked to this conversation."),
    /** Deprecated: use `threadId`. */
    conversationId: z
      .string()
      .min(1)
      .optional()
      .describe("List only the items linked to this conversation.")
      .optional()
      .meta({ deprecated: true }),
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

/**
 * One page of the Inbox list. Open items come first, oldest first.
 * The first page of a search, or of a list that includes archived items,
 * also has the newest archived matches.
 */
export const inboxItemListSchema = z
  .object({
    items: z.array(inboxItemSchema),
    /** Set when more archived items match than the list shows. */
    moreArchived: z.boolean().optional(),
    /** Set when more open items follow. Pass it as `cursor` to read them. */
    nextCursor: z.string().min(1).optional(),
  })
  .strict();

/** `GET /api/inbox-items/count` query. */
export const inboxItemCountQuerySchema = z
  .object({
    /**
     * Extra counts, comma separated. `automations` counts the viewer's
     * Automations that need attention, and `snoozed` their snoozed rows.
     */
    include: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.enum(["automations", "snoozed"]))),
  })
  .strict();

/**
 * The counts behind the Inbox badge, which shows `needsViewer`, and behind
 * the Inbox entries. An Automation alert is an Inbox item, so
 * `needsViewer` counts it.
 */
export const inboxItemCountSchema = z
  .object({
    /**
     * The viewer's own Automations that need attention, as the Automations
     * entry counts them (`scope=attention&owner=me`). Only with
     * `include=automations`.
     */
    automations: z.number().int().nonnegative().optional(),
    /** The `needsViewer` items whose subject is a code change. */
    codeChanges: z.number().int().nonnegative(),
    /** The `needsViewer` items that ask with a form. */
    decisions: z.number().int().nonnegative(),
    /**
     * Open action items assigned to the viewer as a User
     * (`inboxItemNeedsUser`). Notices and items for Everyone do not count.
     */
    needsViewer: z.number().int().nonnegative(),
    /**
     * The Inbox rows that the viewer snoozed and that still have an open
     * item for them, as Snoozed lists them. 0 without `include=snoozed`.
     */
    snoozed: z.number().int().nonnegative(),
    /** The `needsViewer` items that show a To-do (`todoId`). */
    todos: z.number().int().nonnegative(),
  })
  .strict();

/**
 * Conversations linked to an open action item assigned to the viewer. `title`
 * is the newest such item; `count` is how many there are; `waitingSince` is
 * when the oldest was added.
 */
const inboxItemWaitingThreadSchema = z
  .object({
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    /** Open items that need the viewer, newest first. */
    items: z
      .array(
        z
          .object({
            /** The plugin that added the item, such as `github`. */
            plugin: z.string().min(1).optional(),
            title: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
    /** When the oldest of those items was added: when the wait began. */
    waitingSince: z.string().datetime(),
  })
  .strict();

export const inboxItemWaitingThreadsSchema = z
  .object({
    threads: z.array(inboxItemWaitingThreadSchema),
    /** Deprecated: use `threads`. */
    conversations: z
      .array(inboxItemWaitingThreadSchema)
      .optional()
      .meta({ deprecated: true }),
  })
  .strict();

export const inboxItemParamsSchema = z
  .object({
    id: z.string().min(1).describe("Inbox item id from searchInboxItems."),
  })
  .strict();

/** One person action on an Inbox item. */
export const inboxItemActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("take") }).strict(),
  z.object({ action: z.literal("dismiss") }).strict(),
  /**
   * Mark the To-do of a To-do item done, or run the action `id` of the
   * item's subject kind, such as `resume`. Either closes the item as done.
   */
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
