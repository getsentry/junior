import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import { type InboxItemPayload } from "@/inbox/schema";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  isInboxItemForEveryone,
  isOnlyAssignee,
  type InboxItemReader,
} from "@/inbox/access";
import {
  questionLinks,
  subjectKindActionLabel,
  subjectKindActions,
  subjectKindLabel,
  subjectTodo,
} from "@/inbox/subjects";
import { hasAssigneeRoles } from "@/inbox/plugin-dismiss";
import { readRelatedReviewWork, type RelatedReviewWork } from "@/inbox/related";
import { inboxItemHeadline } from "@/inbox/subject-heads";
import { ownerThreadId, type InboxItem } from "@/inbox/store";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  readViewerInboxSnoozes,
  SNOOZE_TIMER_EVENT_TYPE,
  snoozeTimerWakeAtMs,
  type ViewerInboxSnooze,
} from "@/inbox/snoozes/store";
import { snoozeSubjectResource } from "@/inbox/snoozes/subject";
import { readLinkObjectType } from "@/api/objects/resolve";
import type { ActorIdentity } from "@/threads/schema/thread";
import type {
  InboxSnoozeWake,
  InboxViewerSnooze,
} from "@/inbox/snoozes/schema";
import type { InboxSnoozeWakeReason } from "@/db/schema/inbox-snoozes";
import { readHiddenOwners, readItemRoots } from "./item-roots";
import { readInboxItemMentions } from "./mentions";
import { subjectKey } from "@/inbox/subject-links";
import {
  resolveInboxItemSubjects,
  type InboxSubjectView,
} from "./resolve-subjects";
import { inboxItemQuestion } from "@/inbox/request";

// The plugin that owns a link type recognizes the subject, such as a pull
// request from the GitHub plugin, so core keeps no provider URL rules. The
// title and state come from the subject's card, and the ask from the item.
// A question has no subject link or card. A snooze of it can still wait on
// what its first related link names, such as a pull request.
function subjectPayload(
  app: Pick<AppContext, "config" | "plugins">,
  item: Pick<InboxItem, "ask" | "request" | "subject">,
  views: ReadonlyMap<string, InboxSubjectView>,
): InboxItemPayload["subject"] {
  const { subject } = item;
  const view = views.get(subjectKey(subject));
  const url = view?.url;
  const object = view?.object;
  const plugins = app.plugins;
  const label = subjectKindLabel(subject.kind, plugins);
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
    ...(item.ask ? { ask: item.ask } : undefined),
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
): Omit<InboxItemPayload, "needsViewer"> {
  const owner = ownerThreadId(item);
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
    threadIds: conversationHidden ? [] : item.conversationIds,
    createdAt: item.createdAt.toISOString(),
    id: item.id,
    kind: item.kind,
    owner: item.owner,
    status: item.status,
    subject: subjectPayload(app, item, views),
    title: inboxItemHeadline(item),
    updatedAt: item.updatedAt.toISOString(),
    visibility: item.visibility,
    ...(conversationId
      ? { rootThreadId: root?.rootConversationId ?? conversationId }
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
    ...(related && (related.items.length > 0 || related.threadIds.length > 0)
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
export async function inboxItemPayloads(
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
  const [roots, hidden, mentions, related, snoozes, views] = await Promise.all([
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
  ]);
  return items.map((item, index) => {
    const payload = inboxItemPayload(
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
    const snooze = snoozes.snoozed.get(item.id);
    // The Inbox badge (`countInboxItems`) counts the same items. A snoozed
    // item does not count until it wakes.
    const needsViewer =
      item.status === "open" &&
      item.kind === "action" &&
      !snooze &&
      payload.assignees.some((person) => person.userId === viewer.id);
    return {
      ...payload,
      needsViewer,
      ...(snooze
        ? { snoozedByViewer: viewerSnoozePayload(app, snooze) }
        : undefined),
    };
  });
}
