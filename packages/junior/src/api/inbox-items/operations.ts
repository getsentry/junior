import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { getDashboardInboxItemLink } from "@/chat/dashboard-link";
import { throwApiError } from "@/api/http";
import { defineOperation, type SignedInOperation } from "@/api/operation";
import { readLinkObjectType, readObjectLinkTypes } from "@/api/objects/resolve";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import {
  inboxItemCountQuerySchema,
  inboxItemCountSchema,
  inboxItemListQuerySchema,
  inboxItemListSchema,
  inboxItemParamsSchema,
  inboxItemSchema,
  inboxItemWaitingConversationsSchema,
  type InboxItemPayload,
} from "@/api/schema/inbox-item";
import {
  inboxItemReaderForUser,
  inboxItemReaderForUserInConversation,
  itemNeedsUser,
} from "@/chat/inbox-items/access";
import {
  InboxItemActionError,
  readInboxItemForUser,
} from "@/chat/inbox-items/actions";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import type {
  InboxItemFilters,
  InboxItemPosition,
} from "@/chat/inbox-items/search-filters";
import { searchInboxItems, type InboxItem } from "@/chat/inbox-items/store";
import {
  codeChangeSubjectProvider,
  readSubjectLinks,
  subjectKey,
} from "@/chat/inbox-items/subject-links";
import {
  countInboxItemsNeedingUserBySubject,
  listWaitingConversations,
} from "@/chat/inbox-items/waiting";
import { countViewerSnoozes } from "@/chat/inbox-snoozes/viewer";
import { userInputQuestionText } from "@/chat/inbox-items/user-input-request";
import type { AppContext } from "@/app/context-types";
import { inboxItemPayloads } from "./payload";

// A list of open items shows at most this many archived matches, with the
// first page. Open items page oldest first. Creation time never changes, and
// an item that closes while a person reads only leaves the open order, so a
// cursor never skips or repeats an item. A `status` list of closed items
// pages newest closed first: an item closes once, so its place never moves.
// The `waiting` sort pages what waits on the viewer first, newest first, so
// the first page holds what needs them now. An item that starts or stops
// waiting on the viewer while they read can move between the two groups;
// the next read of the first page shows it.
const ARCHIVED_LIMIT = 50;

/**
 * The list that a cursor belongs to. `status` names the closed statuses of
 * a closed list, such as `done,dismissed`; an open list has none. `sort`
 * names the waiting-first order of an open list.
 */
type ListFilters = Pick<
  InboxItemFilters,
  "conversationId" | "forUserId" | "ownerKind" | "query" | "snoozedForUserId"
> & { sort?: "waiting"; status?: string };

const cursorSchema = z
  .object({
    closedAtMs: z.number().int().optional(),
    conversationId: z.string().min(1).optional(),
    createdAtMs: z.number().int(),
    forUserId: z.string().min(1).optional(),
    id: z.string().min(1),
    needsUser: z.boolean().optional(),
    ownerKind: z.enum(["automation", "conversation"]).optional(),
    query: z.string().min(1).optional(),
    snoozedForUserId: z.string().min(1).optional(),
    sort: z.literal("waiting").optional(),
    status: z.string().min(1).optional(),
    version: z.literal(2),
  })
  .strict();

const INVALID_CURSOR = "Invalid inbox item cursor.";

/**
 * Encode the last item of a page as the cursor of the next page. The
 * cursor names its list, so it cannot page through a different list.
 */
function encodeCursor(
  item: InboxItem,
  filters: ListFilters,
  viewer: User,
): string {
  return encodePageCursor(cursorSchema, {
    ...filters,
    ...(filters.status && item.closedAt
      ? { closedAtMs: item.closedAt.getTime() }
      : undefined),
    ...(filters.sort
      ? { needsUser: itemNeedsUser(item, viewer.id) }
      : undefined),
    createdAtMs: item.createdAt.getTime(),
    id: item.id,
    version: 2,
  });
}

/** Decode a cursor of the same list, or stop the request with a 400. */
function decodeCursor(
  cursor: string,
  filters: ListFilters,
): InboxItemPosition & { closedAt?: Date; needsUser?: boolean } {
  const parsed = decodePageCursor(cursorSchema, cursor, INVALID_CURSOR);
  if (
    parsed.conversationId !== filters.conversationId ||
    parsed.forUserId !== filters.forUserId ||
    parsed.ownerKind !== filters.ownerKind ||
    parsed.query !== filters.query ||
    parsed.snoozedForUserId !== filters.snoozedForUserId ||
    parsed.sort !== filters.sort ||
    parsed.status !== filters.status ||
    (filters.status !== undefined && parsed.closedAtMs === undefined) ||
    (filters.sort !== undefined && parsed.needsUser === undefined)
  ) {
    throwApiError(400, INVALID_CURSOR);
  }
  return {
    ...(parsed.closedAtMs !== undefined
      ? { closedAt: new Date(parsed.closedAtMs) }
      : undefined),
    createdAt: new Date(parsed.createdAtMs),
    id: parsed.id,
    ...(parsed.needsUser !== undefined
      ? { needsUser: parsed.needsUser }
      : undefined),
  };
}

/** The HTTP status of each Inbox item action error. */
export const INBOX_ITEM_ERROR_STATUS = {
  conflict: 409,
  forbidden: 403,
  invalid: 400,
  not_found: 404,
} as const;

/** MCP view of one Inbox item. Answers happen in Slack or the dashboard. */
const mcpInboxItemSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["notice", "action"]),
    status: z.enum(["open", "done", "dismissed"]),
    title: z.string(),
    body: z.string(),
    question: z.string().optional(),
    assignees: z
      .array(z.string())
      .describe("Names or emails. Empty when anyone can act."),
    canAct: z.boolean().describe("True when you can answer or dismiss it."),
    conversationIds: z.array(z.string()),
    subject: z
      .object({
        id: z.string(),
        title: z.string().optional(),
        url: z.string().optional(),
      })
      .strict()
      .optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    url: z.string().optional().describe("Dashboard link to answer it."),
  })
  .strict();

/**
 * Map an Inbox item payload to its MCP view. A subject shows only when it
 * is a web link.
 */
function mcpInboxItem(
  app: Pick<AppContext, "config">,
  item: InboxItemPayload,
): z.input<typeof mcpInboxItemSchema> {
  const question = inboxItemQuestion(item.request);
  const url = getDashboardInboxItemLink(app, item.id);
  const subjectTitle = item.subject.object?.title;
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    body: item.body,
    ...(question ? { question: userInputQuestionText(question) } : undefined),
    assignees: item.assignedToEveryone
      ? []
      : item.assignees.map((person) => person.displayName ?? person.email),
    canAct: item.canAct,
    conversationIds: item.conversationIds,
    ...(item.subject.url
      ? {
          subject: {
            id: item.subject.id,
            ...(subjectTitle ? { title: subjectTitle } : undefined),
            url: item.subject.url,
          },
        }
      : undefined),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(url ? { url } : undefined),
  };
}

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** Get one Inbox item, open or closed. */
export const getInboxItemOperation = defineOperation({
  name: "getInboxItem",
  description: "Get one inbox item, open or closed.",
  input: inboxItemParamsSchema,
  output: inboxItemSchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, { app }) => {
    try {
      const item = await readInboxItemForUser(app, viewer, id);
      const [payload] = await inboxItemPayloads(
        app,
        [item],
        viewer,
        inboxItemReaderForUser(viewer),
      );
      return payload!;
    } catch (error) {
      if (error instanceof InboxItemActionError) {
        throwApiError(
          INBOX_ITEM_ERROR_STATUS[error.code],
          error.message,
          error,
        );
      }
      throw error;
    }
  },
  api: { method: "GET", path: "/api/inbox-items/:id" },
  mcp: {
    title: "Get inbox item",
    scope: "inbox_items:read",
    output: {
      schema: z.object({ item: mcpInboxItemSchema }).strict(),
      toOutput: (item, { app }) => ({ item: mcpInboxItem(app, item) }),
    },
  },
});

/** Search the Inbox items that the viewer can see. */
export const searchInboxItemsOperation = defineOperation({
  name: "searchInboxItems",
  description:
    "Search the inbox items that you can see. An inbox item is a question or notice that waits for a person. Open items come by default. Pass status to list closed ones.",
  input: inboxItemListQuerySchema,
  output: inboxItemListSchema,
  annotations: readAnnotations,
  run: async (viewer: User, input, { app }) => {
    const filters: ListFilters = {
      ...(input.conversationId
        ? { conversationId: input.conversationId }
        : undefined),
      ...(input.for === "viewer" ? { forUserId: viewer.id } : undefined),
      ...(input.owner ? { ownerKind: input.owner } : undefined),
      ...(input.q ? { query: input.q } : undefined),
      ...(input.snoozed ? { snoozedForUserId: viewer.id } : undefined),
      ...(input.status[0] === "open"
        ? input.sort
          ? { sort: input.sort }
          : undefined
        : { status: [...input.status].sort().join(",") }),
    };
    const after = input.cursor
      ? decodeCursor(input.cursor, filters)
      : undefined;
    const db = app.sql.db();
    // A person in the Conversation sees every item linked to it.
    const reader = filters.conversationId
      ? await inboxItemReaderForUserInConversation(
          app,
          viewer,
          filters.conversationId,
        )
      : inboxItemReaderForUser(viewer);
    // Read one more item than a page to learn whether more follow.
    if (filters.status) {
      const closed = await searchInboxItems(db, reader, {
        ...filters,
        limit: input.limit + 1,
        order: "closed",
        statuses: input.status,
        ...(after?.closedAt
          ? { closedBefore: { closedAt: after.closedAt, id: after.id } }
          : undefined),
      });
      const page = closed.slice(0, input.limit);
      const last = page.at(-1);
      return {
        items: await inboxItemPayloads(app, page, viewer, reader),
        ...(closed.length > input.limit && last
          ? { nextCursor: encodeCursor(last, filters, viewer) }
          : undefined),
      };
    }
    // The archived matches come once, with the first page. They do not
    // depend on the open page, so both reads run at once.
    const [open, archived] = await Promise.all([
      searchInboxItems(db, reader, {
        ...filters,
        // The viewer's Inbox hides the rows they snoozed until they wake. A
        // Conversation's own list and a search still show them.
        ...(input.for === "viewer" &&
        !filters.conversationId &&
        !filters.query &&
        !filters.snoozedForUserId
          ? { awakeForUserId: viewer.id }
          : undefined),
        limit: input.limit + 1,
        statuses: ["open"],
        ...(filters.sort
          ? {
              order: { needsUserId: viewer.id },
              ...(after
                ? {
                    afterWaiting: {
                      createdAt: after.createdAt,
                      id: after.id,
                      needsUser: after.needsUser === true,
                    },
                  }
                : undefined),
            }
          : { order: "oldest", ...(after ? { after } : undefined) }),
      }),
      (filters.query || input.include === "archived") && !after
        ? searchInboxItems(db, reader, {
            ...filters,
            limit: ARCHIVED_LIMIT + 1,
            statuses: ["done", "dismissed"],
          })
        : [],
    ]);
    const page = open.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: await inboxItemPayloads(
        app,
        [...page, ...archived.slice(0, ARCHIVED_LIMIT)],
        viewer,
        reader,
      ),
      ...(archived.length > ARCHIVED_LIMIT
        ? { moreArchived: true }
        : undefined),
      ...(open.length > input.limit && last
        ? { nextCursor: encodeCursor(last, filters, viewer) }
        : undefined),
    };
  },
  api: { method: "GET", path: "/api/inbox-items" },
  mcp: {
    title: "Search inbox items",
    scope: "inbox_items:read",
    output: {
      schema: z
        .object({
          items: z.array(mcpInboxItemSchema),
          nextCursor: z
            .string()
            .optional()
            .describe("Set when more items follow. Pass it as `cursor`."),
        })
        .strict(),
      toOutput: ({ items, nextCursor }, { app }) => ({
        items: items.map((item) => mcpInboxItem(app, item)),
        ...(nextCursor ? { nextCursor } : undefined),
      }),
    },
  },
});

/** Every Inbox item operation that MCP serves. */
/** Count the Inbox items behind the Inbox badge and entries. */
export const countInboxItemsOperation = defineOperation({
  name: "countInboxItems",
  description:
    "Count the inbox items that wait for you: all of them, the code changes, the decisions, and the To-dos.",
  input: inboxItemCountQuerySchema,
  output: inboxItemCountSchema,
  annotations: readAnnotations,
  run: async (viewer, { include }, { app }) => {
    const db = app.sql.db();
    // One query counts the badge, both bundles, and the Automation alerts.
    // The snoozed count runs only when the request asks for it.
    const [subjects, snoozed] = await Promise.all([
      countInboxItemsNeedingUserBySubject(db, viewer.id),
      include.includes("snoozed") ? countViewerSnoozes(app, viewer) : 0,
    ]);
    // Pull requests count a code change's own asks. A question that cites
    // one is a decision: its subject has no link.
    const links = await readSubjectLinks(
      app,
      db,
      subjects.map((subject) => ({
        subject: { id: subject.subjectId, kind: subject.subjectKind },
      })),
    );
    // The Automations badge counts the alerts that its To do lists.
    let automations = 0;
    const linkTypes = readObjectLinkTypes(app, app.plugins);
    let codeChanges = 0;
    let decisions = 0;
    let needsViewer = 0;
    let todos = 0;
    for (const subject of subjects) {
      automations += subject.automations;
      needsViewer += subject.total;
      decisions += subject.decisions;
      todos += subject.todos;
      const key = { id: subject.subjectId, kind: subject.subjectKind };
      const url = links.get(subjectKey(key));
      if (
        codeChangeSubjectProvider(key.kind, app.plugins) ||
        (url && readLinkObjectType(app, url, linkTypes) === "code_change")
      ) {
        codeChanges += subject.total;
      }
    }
    return {
      ...(include.includes("automations") ? { automations } : undefined),
      codeChanges,
      decisions,
      needsViewer,
      snoozed,
      todos,
    };
  },
  api: { method: "GET", path: "/api/inbox-items/count" },
});

/** List the Conversations that wait on the viewer. */
export const listWaitingConversationsOperation = defineOperation({
  name: "listWaitingConversations",
  description: "List the conversations that wait for you.",
  input: z.object({}),
  output: inboxItemWaitingConversationsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    conversations: await listWaitingConversations(app.sql.db(), viewer.id),
  }),
  api: { method: "GET", path: "/api/inbox-items/waiting-conversations" },
});

/** Every Inbox item operation. Static routes come before `/:id` routes. */
export const inboxItemOperations: readonly SignedInOperation[] = [
  searchInboxItemsOperation,
  countInboxItemsOperation,
  listWaitingConversationsOperation,
  getInboxItemOperation,
];
