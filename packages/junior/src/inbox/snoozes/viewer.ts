import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ObjectLinkApp } from "@/chat/object-cards/link-types";
import type { User } from "@sentry/junior-plugin-api";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { mapBounded } from "@/fan-out";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  canActOnInboxItem,
  canUserReadInboxItem,
  inboxItemForUser,
  inboxItemReaderForUser,
  inboxItemReaderForUserInThread,
  inboxItemVisibleTo,
} from "@/inbox-items/access";
import { joinInboxItemOwner } from "@/inbox-items/owner";
import { getInboxItem, ownerThreadId } from "@/inbox-items/store";
import { readSubjectLinks, subjectKey } from "@/chat/plugins/subject-links";
import { questionLinks } from "@/inbox-items/subjects";
import { juniorThreads } from "@/db/schema/threads";
import { inboxItemRequest, itemQuestion } from "@/inbox-items/question-content";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { juniorQuestions } from "@/db/schema/questions";
import {
  inboxItemInRow,
  inboxItemSnoozedBy,
  settleInboxSnoozes,
  snoozeInboxItems,
  snoozeTimerId,
  snoozeTimerTrigger,
  unsnoozeInboxRow,
  type InboxSnoozeTriggerInput,
} from "@/inbox-items/snoozes";
import {
  snoozeSubjectResource,
  viewerSnoozeResource,
  type SnoozeResource,
} from "./subject";
import { scheduleInboxSnoozeTimer } from "./triggers";

export interface InboxSnoozeSubject {
  threadId?: string;
  inboxItemId?: string;
}

export class InboxSnoozeInputError extends Error {}

export class InboxRowNotFoundError extends Error {}

async function rootThreadId(
  app: ObjectLinkApp,
  threadId: string,
): Promise<string | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      threadId: juniorThreads.threadId,
      rootThreadId: juniorThreads.rootThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row ? (row.rootThreadId ?? row.threadId) : undefined;
}

async function rootThreadIds(
  app: ObjectLinkApp,
  threadIds: string[],
): Promise<string[]> {
  if (threadIds.length === 0) return [];
  const rows = await app.sql
    .db()
    .select({
      threadId: juniorThreads.threadId,
      rootThreadId: juniorThreads.rootThreadId,
    })
    .from(juniorThreads)
    .where(inArray(juniorThreads.threadId, threadIds));
  return rows.map((row) => row.rootThreadId ?? row.threadId);
}

interface RowItem {
  canAct: boolean;
  id: string;
  subjectUrl: string | undefined;
}

async function visibleRowItems(
  app: ObjectLinkApp,
  user: User,
  root: string | undefined,
  inboxItemId: string | undefined,
): Promise<RowItem[]> {
  if (inboxItemId) {
    const item = await getInboxItem(app.sql.db(), inboxItemId);
    const owner = item && ownerThreadId(item);
    const inRow =
      root === undefined ||
      (item
        ? await rootThreadIds(app, [
            ...item.threadIds,
            ...(owner ? [owner] : []),
          ])
        : []
      ).includes(root);
    if (
      item?.status === "open" &&
      inRow &&
      (await canUserReadInboxItem(app, item, user))
    ) {
      const links = await readSubjectLinks(app, app.sql.db(), [item]);
      return [
        {
          canAct: canActOnInboxItem(item, user.id),
          id: item.id,
          subjectUrl: snoozeLink(item, links),
        },
      ];
    }
    return [];
  }
  if (!root) return [];
  const reader = await inboxItemReaderForUserInThread(app, user, root);
  const rows = await joinInboxItemOwner(
    app.sql
      .db()
      .select({
        canAct: sql<boolean>`${inboxItemForUser(user.id, ["open"])}`,
        id: juniorInboxItems.id,
        request: inboxItemRequest,
        subjectId: juniorInboxItems.subjectId,
        subjectKind: juniorInboxItems.subjectKind,
      })
      .from(juniorInboxItems)
      .leftJoin(juniorQuestions, itemQuestion)
      .$dynamic(),
  ).where(
    and(
      eq(juniorInboxItems.status, "open"),
      inboxItemVisibleTo(reader, ["open"]),
      inboxItemInRow(root),
    ),
  );
  const items = rows.map((row) => ({
    request: row.request,
    subject: { id: row.subjectId, kind: row.subjectKind },
  }));
  const links = await readSubjectLinks(app, app.sql.db(), items);
  return rows.map((row, index) => ({
    canAct: row.canAct,
    id: row.id,
    subjectUrl: snoozeLink(items[index]!, links),
  }));
}

function snoozeLink(
  item: Parameters<typeof questionLinks>[0],
  links: ReadonlyMap<string, string>,
): string | undefined {
  return links.get(subjectKey(item.subject)) ?? questionLinks(item)[0];
}

interface ViewerSnoozeTrigger {
  eventType: string;
  outcome: "wake" | "resolve";
  resourceUrl?: string;
}

async function namedResources(
  app: ObjectLinkApp,
  user: User,
  triggers: readonly ViewerSnoozeTrigger[],
): Promise<Map<string, SnoozeResource>> {
  const urls = [
    ...new Set(triggers.flatMap((trigger) => trigger.resourceUrl ?? [])),
  ];
  const catalog = buildEventCatalog(app);
  const resources = await mapBounded(urls, (url) =>
    viewerSnoozeResource(app, user, catalog, url),
  );
  const named = new Map<string, SnoozeResource>();
  for (const [index, url] of urls.entries()) {
    const resource = resources[index];
    if (!resource) {
      throw new InboxSnoozeInputError(`A snooze cannot wait on ${url}.`);
    }
    named.set(url, resource);
  }
  return named;
}

function itemTriggers(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  item: RowItem,
  triggers: readonly ViewerSnoozeTrigger[],
  named: ReadonlyMap<string, SnoozeResource>,
): InboxSnoozeTriggerInput[] | undefined {
  const subject =
    item.subjectUrl &&
    snoozeSubjectResource(buildEventCatalog(app), item.subjectUrl);
  const aimed: InboxSnoozeTriggerInput[] = [];
  for (const trigger of triggers) {
    const resource = trigger.resourceUrl
      ? named.get(trigger.resourceUrl)
      : subject;
    if (
      !resource ||
      !resource.events.includes(trigger.eventType) ||
      (trigger.outcome === "resolve" && !item.canAct)
    ) {
      return undefined;
    }
    aimed.push({
      eventType: trigger.eventType,
      identifier: resource.identifier,
      namespace: resource.namespace,
      outcome: trigger.outcome,
    });
  }
  return aimed;
}

function itemsWithTriggers(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  items: readonly RowItem[],
  triggers: readonly ViewerSnoozeTrigger[],
  named: ReadonlyMap<string, SnoozeResource>,
): { item: RowItem; triggers: InboxSnoozeTriggerInput[] }[] {
  const taken = items.flatMap((item) => {
    const aimed = itemTriggers(app, item, triggers, named);
    return aimed ? [{ item, triggers: aimed }] : [];
  });
  if (taken.length === 0) {
    throw new InboxSnoozeInputError(
      "No item in the row takes these Events from this viewer.",
    );
  }
  return taken;
}

export async function createViewerSnooze(
  app: ObjectLinkApp,
  user: User,
  input: {
    subject: InboxSnoozeSubject;
    triggers?: readonly ViewerSnoozeTrigger[];
    untilClosed?: true;
    wakeAtMs?: number;
  },
  nowMs = Date.now(),
): Promise<string[]> {
  const { wakeAtMs } = input;
  const ends = wakeAtMs !== undefined || Boolean(input.triggers?.length);
  if (ends === Boolean(input.untilClosed)) {
    throw new InboxSnoozeInputError(
      "Set a wake time or a trigger, or snooze until the item closes.",
    );
  }
  if (wakeAtMs !== undefined && wakeAtMs <= nowMs) {
    throw new InboxSnoozeInputError("The wake time must be in the future.");
  }
  const { threadId, inboxItemId } = input.subject;
  const root =
    threadId === undefined ? undefined : await rootThreadId(app, threadId);
  const items =
    threadId === undefined || root
      ? await visibleRowItems(app, user, root, inboxItemId)
      : [];
  if (items.length === 0) {
    throw new InboxRowNotFoundError("Inbox row was not found.");
  }
  const triggers = input.triggers ?? [];
  const snoozed = itemsWithTriggers(
    app,
    items,
    triggers,
    await namedResources(app, user, triggers),
  );
  const timerId = wakeAtMs === undefined ? undefined : snoozeTimerId(wakeAtMs);
  if (timerId && wakeAtMs !== undefined) {
    await scheduleInboxSnoozeTimer(app, timerId, wakeAtMs);
  }
  const snoozeIds = await snoozeInboxItems(app.sql.db(), {
    items: snoozed.map(({ item, triggers }) => ({
      inboxItemId: item.id,
      triggers: [
        ...(timerId ? [snoozeTimerTrigger(timerId)] : []),
        ...triggers,
      ],
    })),
    nowMs,
    userId: user.id,
  });
  if (wakeAtMs !== undefined && Date.now() >= wakeAtMs) {
    await settleInboxSnoozes(app.sql.db(), {
      reason: { kind: "time" },
      snoozeIds,
      state: "woken",
    });
  }
  return snoozed.map(({ item }) => item.id);
}

export async function unsnoozeViewerRow(
  app: ObjectLinkApp,
  user: User,
  subject: InboxSnoozeSubject,
): Promise<void> {
  const { threadId, inboxItemId } = subject;
  if (inboxItemId) {
    await unsnoozeInboxRow(app.sql.db(), { inboxItemId, userId: user.id });
    return;
  }
  const root = threadId && (await rootThreadId(app, threadId));
  if (!root) return;
  await unsnoozeInboxRow(app.sql.db(), {
    rootThreadId: root,
    userId: user.id,
  });
}

export async function countViewerSnoozes(
  app: ObjectLinkApp,
  user: User,
): Promise<number> {
  const [row] = await joinInboxItemOwner(
    app.sql.db().select({ count: count() }).from(juniorInboxItems).$dynamic(),
  ).where(
    and(
      eq(juniorInboxItems.status, "open"),
      inboxItemVisibleTo(inboxItemReaderForUser(user), ["open"]),
      inboxItemForUser(user.id, ["open"]),
      inboxItemSnoozedBy(user.id),
    ),
  );
  return row?.count ?? 0;
}
