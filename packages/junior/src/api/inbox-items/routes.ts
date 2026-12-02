import type { AppContext } from "@/app/context-types";
import type {
  InboxItemFilters,
  InboxItemPosition,
} from "@/chat/inbox-items/search-filters";
import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import * as z from "zod";
import { jsonResponse, throwApiError } from "@/api/http";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import type { JuniorApiEnv } from "@/api/route";
import { apiErrorSchema } from "@/api/schema/response";
import {
  inboxItemActionSchema,
  inboxItemCountQuerySchema,
  inboxItemCountSchema,
  inboxItemListQuerySchema,
  inboxItemListSchema,
  inboxItemParamsSchema,
  inboxItemSchema,
  inboxItemWaitingConversationsSchema,
  type InboxItemPayload,
} from "@/api/schema/inbox-item";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  isInboxItemForEveryone,
  isOnlyAssignee,
  itemNeedsUser,
  inboxItemReaderForUser,
  inboxItemReaderForUserInConversation,
  type InboxItemReader,
} from "@/chat/inbox-items/access";
import {
  questionLinks,
  subjectKindActionLabel,
  subjectKindActions,
  subjectKindDismissNote,
  subjectKindLabel,
  subjectTodo,
} from "@/chat/inbox-items/subjects";
import { hasAssigneeRoles } from "@/chat/inbox-items/plugin-dismiss";
import {
  actOnInboxItem,
  readInboxItemForUser,
  InboxItemActionError,
} from "@/chat/inbox-items/actions";
import {
  readRelatedReviewWork,
  type RelatedReviewWork,
} from "@/chat/inbox-items/related";
import { readSubjectAsks } from "@/chat/inbox-items/subject-asks";
import {
  ownerConversationId,
  searchInboxItems,
  type InboxItem,
} from "@/chat/inbox-items/store";
import {
  countInboxItemsNeedingUserBySubject,
  listWaitingConversations,
} from "@/chat/inbox-items/waiting";
import type { InboxItemDelivery } from "@/chat/inbox-items/changes";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  clearInboxWakeReasons,
  readViewerInboxSnoozes,
  SNOOZE_TIMER_EVENT_TYPE,
  snoozeTimerWakeAtMs,
  type ViewerInboxSnooze,
} from "@/chat/inbox-snoozes/store";
import { snoozeSubjectResource } from "@/chat/inbox-snoozes/subject";
import { countViewerSnoozes } from "@/chat/inbox-snoozes/viewer";
import { readLinkObjectType, readObjectLinkTypes } from "@/api/objects/resolve";
import type { ActorIdentity } from "@/api/schema/conversation";
import type {
  InboxSnoozeWake,
  InboxViewerSnooze,
} from "@/api/schema/inbox-snooze";
import type { InboxSnoozeWakeReason } from "@/db/schema/inbox-snoozes";
import { readHiddenOwners, readItemRoots } from "./item-roots";
import { readInboxItemMentions } from "./mentions";
import {
  codeChangeSubjectProvider,
  readSubjectLinks,
  subjectKey,
} from "@/chat/inbox-items/subject-links";
import {
  resolveInboxItemSubjects,
  type InboxSubjectView,
} from "./resolve-subjects";
import { inboxItemQuestion } from "@/chat/inbox-items/request";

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

const ERROR_STATUS = {
  conflict: 409,
  forbidden: 403,
  invalid: 400,
  not_found: 404,
} as const;

// The plugin that owns a link type recognizes the subject, such as a pull
// request from the GitHub plugin, so core keeps no provider URL rules. The
// title and state come from the subject's card, and the ask from its plugin.
// A question has no subject link or card. A snooze of it can still wait on
// what its first related link names, such as a pull request.
function subjectPayload(
  app: Pick<AppContext, "config" | "plugins">,
  item: Pick<InboxItem, "request" | "subject">,
  views: ReadonlyMap<string, InboxSubjectView>,
  viewer: User,
): InboxItemPayload["subject"] {
  const { subject } = item;
  const view = views.get(subjectKey(subject));
  const url = view?.url;
  const object = view?.object;
  const plugins = app.plugins;
  const label = subjectKindLabel(subject.kind, plugins);
  const dismissNote = subjectKindDismissNote(
    subject.kind,
    plugins,
    object,
    viewer,
  );
  const actions = subjectKindActions(subject.kind, plugins);
  const objectType = url && readLinkObjectType(app, url);
  const snoozeUrl = url ?? questionLinks(item)[0];
  const resource =
    snoozeUrl && snoozeSubjectResource(buildEventCatalog(app), snoozeUrl);
  return {
    id: subject.id,
    kind: subject.kind,
    ...(actions.length > 0
      ? {
          actions: actions.map(({ icon, id, label }) => ({
            id,
            label,
            ...(icon ? { icon } : undefined),
          })),
        }
      : undefined),
    ...(label ? { label } : undefined),
    ...(dismissNote ? { dismissNote } : undefined),
    ...(url ? { url } : undefined),
    ...(object ? { object } : undefined),
    ...(objectType ? { objectType } : undefined),
    ...(resource
      ? {
          resource: {
            events: [...resource.events],
            namespace: resource.namespace,
            phrases: { ...resource.phrases },
            resourceType: resource.resourceType,
          },
        }
      : undefined),
  };
}

// The Event's source says how it reads after the resource's name, such as
// "is merged" from the GitHub plugin.
function eventPhrase(
  app: Pick<AppContext, "config" | "plugins">,
  namespace: string,
  eventType: string,
) {
  return buildEventCatalog(app)[namespace]?.events[eventType]?.phrase;
}

function wakePayload(
  app: Pick<AppContext, "config" | "plugins">,
  reason: InboxSnoozeWakeReason,
): InboxSnoozeWake {
  if (reason.kind === "time") return reason;
  const phrase = eventPhrase(app, reason.namespace, reason.eventType);
  return {
    eventType: reason.eventType,
    kind: "event",
    resource: reason.identifier,
    ...(phrase ? { phrase } : undefined),
  };
}

// A snooze's wake time is a timer trigger.
function isSnoozeTimer(trigger: ViewerInboxSnooze["triggers"][number]) {
  return trigger.eventType === SNOOZE_TIMER_EVENT_TYPE;
}

/** What ends the viewer's snooze of an item, as its row says it. */
function viewerSnoozePayload(
  app: Pick<AppContext, "config" | "plugins">,
  snooze: ViewerInboxSnooze,
): InboxViewerSnooze {
  const events = snooze.triggers
    .filter((trigger) => !isSnoozeTimer(trigger))
    .map((trigger) => {
      const phrase = eventPhrase(app, trigger.namespace, trigger.eventType);
      return {
        eventType: trigger.eventType,
        outcome: trigger.outcome,
        resource: trigger.identifier,
        ...(phrase ? { phrase } : undefined),
      };
    });
  const timer = snooze.triggers.find(isSnoozeTimer);
  const wakeAtMs = timer && snoozeTimerWakeAtMs(timer.identifier);
  return {
    snoozedAt: snooze.createdAt.toISOString(),
    ...(snooze.triggers.length === 0
      ? { untilClosed: true as const }
      : undefined),
    ...(wakeAtMs !== undefined
      ? { wakeAt: new Date(wakeAtMs).toISOString() }
      : timer
        ? { untilSetTime: true as const }
        : undefined),
    ...(events.length > 0 ? { events } : undefined),
  };
}

/** Build the API payload of one Inbox item for its viewer. */
function inboxItemPayload(
  app: Pick<AppContext, "config" | "plugins">,
  item: InboxItem,
  viewer: User,
  roots: Awaited<ReturnType<typeof readItemRoots>>,
  mentions: readonly ActorIdentity[],
  related: RelatedReviewWork | undefined,
  wake: InboxSnoozeWakeReason | undefined,
  views: ReadonlyMap<string, InboxSubjectView>,
  hidden: ReadonlySet<string>,
): InboxItemPayload {
  const owner = ownerConversationId(item);
  // The viewer sees the item but not its Conversation, so the payload names
  // no Conversation, Turn, or tree.
  const conversationHidden = owner !== undefined && hidden.has(owner);
  const conversationId = conversationHidden ? undefined : owner;
  const root = conversationId ? roots.get(conversationId) : undefined;
  const todo = subjectTodo(item.subject);
  const question = inboxItemQuestion(item.request);
  const closeAction = subjectKindActionLabel(
    item.subject.kind,
    app.plugins,
    item.closeAction,
  );
  return {
    ...(root ? { addedByLabel: root.label } : undefined),
    assignedToEveryone: isInboxItemForEveryone(item),
    assignees: item.assignees,
    body: item.body,
    canAct: canActOnInboxItem(item, viewer.id),
    canAnswer: canAnswerInboxItem(item, viewer.id),
    canTake:
      canActOnInboxItem(item, viewer.id) &&
      !isOnlyAssignee(item, viewer.id) &&
      !hasAssigneeRoles(app, item),
    conversationIds: conversationHidden ? [] : item.conversationIds,
    createdAt: item.createdAt.toISOString(),
    id: item.id,
    kind: item.kind,
    owner: item.owner,
    status: item.status,
    subject: subjectPayload(app, item, views, viewer),
    title: item.title,
    updatedAt: item.updatedAt.toISOString(),
    visibility: item.visibility,
    ...(conversationId
      ? { rootConversationId: root?.rootConversationId ?? conversationId }
      : undefined),
    ...(item.answer ? { answer: item.answer } : undefined),
    ...(item.answeredBy ? { answeredBy: item.answeredBy } : undefined),
    ...(item.addedByTurnId && !conversationHidden
      ? { addedByTurnId: item.addedByTurnId }
      : undefined),
    ...(item.addedByAutomationId
      ? { automationId: item.addedByAutomationId }
      : undefined),
    ...(closeAction ? { closeAction } : undefined),
    ...(item.closeReason ? { closeReason: item.closeReason } : undefined),
    ...(item.closedAt ? { closedAt: item.closedAt.toISOString() } : undefined),
    ...(item.closedBy ? { closedBy: item.closedBy } : undefined),
    ...(mentions.length > 0 ? { mentions: [...mentions] } : undefined),
    ...(related &&
    (related.items.length > 0 || related.conversationIds.length > 0)
      ? { related }
      : undefined),
    // A notice's request holds only related links. Its card shows them.
    ...(item.request && (question || item.request.related?.length)
      ? { request: question ?? item.request }
      : undefined),
    ...(todo ? { todoId: todo.id } : undefined),
    ...(wake ? { wake: wakePayload(app, wake) } : undefined),
  };
}

/**
 * Build the payloads of a page of items, with the root of each one, the
 * people they mention, the card of each subject, and the related work and
 * wake reason of the open ones. Each read covers the page, and the reads
 * run at once.
 */
async function inboxItemPayloads(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
  >,
  items: readonly InboxItem[],
  viewer: User,
  reader: InboxItemReader,
): Promise<InboxItemPayload[]> {
  const db = app.sql.db();
  const [roots, hidden, mentions, related, snoozes, views, asks] =
    await Promise.all([
      readItemRoots(db, items, viewer),
      readHiddenOwners(app, db, items, viewer),
      readInboxItemMentions(app, app.sql, items),
      readRelatedReviewWork(db, reader, viewer, items),
      readViewerInboxSnoozes(db, {
        inboxItemIds: items
          .filter((item) => item.status === "open")
          .map((item) => item.id),
        userId: viewer.id,
      }),
      resolveInboxItemSubjects(app, viewer, items, { cacheOnly: true }),
      readSubjectAsks(db, app.plugins, items),
    ]);
  return items.map((item, index) => {
    const ask = asks.get(item.id);
    const shown = inboxItemPayload(
      app,
      item,
      viewer,
      roots,
      mentions[index]!,
      related.get(item.id),
      snoozes.wakeReasons.get(item.id),
      views,
      hidden,
    );
    const payload = ask
      ? { ...shown, subject: { ...shown.subject, ask } }
      : shown;
    const snooze = snoozes.snoozed.get(item.id);
    return snooze
      ? { ...payload, snoozedByViewer: viewerSnoozePayload(app, snooze) }
      : payload;
  });
}

function actionErrorResponse(error: unknown): Response {
  if (error instanceof InboxItemActionError) {
    return jsonResponse(
      apiErrorSchema,
      { error: error.message },
      { status: ERROR_STATUS[error.code] },
    );
  }
  throw error;
}

/** Create the authenticated Inbox routes. */
export function createInboxItemRoutes(services: {
  app: AppContext;
  delivery: InboxItemDelivery;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.get(
    "/",
    requireViewer,
    validateRequest(
      "query",
      inboxItemListQuerySchema,
      "Invalid inbox item query.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const query = context.req.valid("query");
      const filters: ListFilters = {
        ...(query.conversationId
          ? { conversationId: query.conversationId }
          : undefined),
        ...(query.for === "viewer" ? { forUserId: viewer.id } : undefined),
        ...(query.owner ? { ownerKind: query.owner } : undefined),
        ...(query.q ? { query: query.q } : undefined),
        ...(query.snoozed ? { snoozedForUserId: viewer.id } : undefined),
        ...(query.status[0] === "open"
          ? query.sort
            ? { sort: query.sort }
            : undefined
          : { status: [...query.status].sort().join(",") }),
      };
      const after = query.cursor
        ? decodeCursor(query.cursor, filters)
        : undefined;
      const db = services.app.sql.db();
      // A person in the Conversation sees every item linked to it.
      const reader = filters.conversationId
        ? await inboxItemReaderForUserInConversation(
            services.app,
            viewer,
            filters.conversationId,
          )
        : inboxItemReaderForUser(viewer);
      // Read one more item than a page to learn whether more follow.
      if (filters.status) {
        const closed = await searchInboxItems(db, reader, {
          ...filters,
          limit: query.limit + 1,
          order: "closed",
          statuses: query.status,
          ...(after?.closedAt
            ? { closedBefore: { closedAt: after.closedAt, id: after.id } }
            : undefined),
        });
        const page = closed.slice(0, query.limit);
        const last = page.at(-1);
        return jsonResponse(inboxItemListSchema, {
          items: await inboxItemPayloads(services.app, page, viewer, reader),
          ...(closed.length > query.limit && last
            ? { nextCursor: encodeCursor(last, filters, viewer) }
            : undefined),
        });
      }
      // The archived matches come once, with the first page. They do not
      // depend on the open page, so both reads run at once.
      const [open, archived] = await Promise.all([
        searchInboxItems(db, reader, {
          ...filters,
          // The viewer's Inbox hides the rows they snoozed until they wake. A
          // Conversation's own list and a search still show them.
          ...(query.for === "viewer" &&
          !filters.conversationId &&
          !filters.query &&
          !filters.snoozedForUserId
            ? { awakeForUserId: viewer.id }
            : undefined),
          limit: query.limit + 1,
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
        (filters.query || query.include === "archived") && !after
          ? searchInboxItems(db, reader, {
              ...filters,
              limit: ARCHIVED_LIMIT + 1,
              statuses: ["done", "dismissed"],
            })
          : [],
      ]);
      const page = open.slice(0, query.limit);
      const last = page.at(-1);
      return jsonResponse(inboxItemListSchema, {
        items: await inboxItemPayloads(
          services.app,
          [...page, ...archived.slice(0, ARCHIVED_LIMIT)],
          viewer,
          reader,
        ),
        ...(archived.length > ARCHIVED_LIMIT
          ? { moreArchived: true }
          : undefined),
        ...(open.length > query.limit && last
          ? { nextCursor: encodeCursor(last, filters, viewer) }
          : undefined),
      });
    },
  );
  app.get(
    "/count",
    requireViewer,
    validateRequest(
      "query",
      inboxItemCountQuerySchema,
      "Invalid inbox item count query.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const query = context.req.valid("query");
      const db = services.app.sql.db();
      // One query counts the badge, both bundles, and the Automation alerts.
      // The snoozed count runs only when the request asks for it.
      const [subjects, snoozed] = await Promise.all([
        countInboxItemsNeedingUserBySubject(db, viewer.id),
        query.include.includes("snoozed")
          ? countViewerSnoozes(services.app, viewer)
          : 0,
      ]);
      // Pull requests count a code change's own asks. A question that cites
      // one is a decision: its subject has no link.
      const links = await readSubjectLinks(
        services.app,
        db,
        subjects.map((subject) => ({
          subject: { id: subject.subjectId, kind: subject.subjectKind },
        })),
      );
      // The Automations badge counts the alerts that its To do lists.
      let automations = 0;
      const linkTypes = readObjectLinkTypes(services.app, services.app.plugins);
      let codeChanges = 0;
      let decisions = 0;
      let needsViewer = 0;
      let todos = 0;
      for (const subject of subjects) {
        automations += subject.automations;
        needsViewer += subject.total;
        decisions += subject.decisions;
        todos += subject.todos;
        const key = {
          id: subject.subjectId,
          kind: subject.subjectKind,
        };
        const url = links.get(subjectKey(key));
        if (
          codeChangeSubjectProvider(key.kind, services.app.plugins) ||
          (url &&
            readLinkObjectType(services.app, url, linkTypes) === "code_change")
        ) {
          codeChanges += subject.total;
        }
      }
      return jsonResponse(inboxItemCountSchema, {
        ...(query.include.includes("automations")
          ? { automations }
          : undefined),
        codeChanges,
        decisions,
        needsViewer,
        snoozed,
        todos,
      });
    },
  );
  app.get("/waiting-conversations", requireViewer, async (context) => {
    const viewer = context.get("viewer");
    return jsonResponse(inboxItemWaitingConversationsSchema, {
      conversations: await listWaitingConversations(
        services.app.sql.db(),
        viewer.id,
      ),
    });
  });
  app.get(
    "/:id",
    requireViewer,
    validateRequest("param", inboxItemParamsSchema, "Invalid inbox item."),
    async (context) => {
      const viewer = context.get("viewer");
      try {
        const item = await readInboxItemForUser(
          services.app,
          viewer,
          context.req.valid("param").id,
        );
        const [payload] = await inboxItemPayloads(
          services.app,
          [item],
          viewer,
          inboxItemReaderForUser(viewer),
        );
        return jsonResponse(inboxItemSchema, payload!);
      } catch (error) {
        return actionErrorResponse(error);
      }
    },
  );
  app.post(
    "/:id/actions",
    requireViewer,
    validateRequest("param", inboxItemParamsSchema, "Invalid inbox item."),
    validateRequest("json", inboxItemActionSchema, "Invalid action."),
    async (context) => {
      const viewer = context.get("viewer");
      const body = context.req.valid("json");
      const { id } = context.req.valid("param");
      try {
        const item = await actOnInboxItem(services.app, {
          action: body.action,
          delivery: services.delivery,
          id,
          user: viewer,
          ...(body.action === "submit"
            ? { answer: { ...body.answer, requestId: id } }
            : undefined),
          ...(body.action === "done" && body.id
            ? { kindAction: body.id }
            : undefined),
        });
        // The viewer acted on the item, so it no longer says why it woke.
        await clearInboxWakeReasons(services.app.sql.db(), {
          inboxItemIds: [id],
          userId: viewer.id,
        });
        const [payload] = await inboxItemPayloads(
          services.app,
          [item],
          viewer,
          inboxItemReaderForUser(viewer),
        );
        return jsonResponse(inboxItemSchema, payload!);
      } catch (error) {
        return actionErrorResponse(error);
      }
    },
  );
  return app;
}
