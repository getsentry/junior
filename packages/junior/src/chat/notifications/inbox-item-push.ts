import type { NotificationsContext } from "@/chat/notifications/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { and, eq, gte, notExists, or } from "drizzle-orm";
import * as z from "zod";
import {
  getDashboardThreadLink,
  getDashboardInboxItemLink,
} from "@/chat/dashboard-link";
import { updateTimerIndex, type TimerIndex } from "@/chat/events/timer-index";
import { mapBounded } from "@/fan-out";
import {
  claimInboxItemPush,
  clearInboxItemDeliveries,
  listInboxItemPushUserIds,
  recordInboxItemSlackCard,
  recordRepeatInboxItemPush,
  type InboxItemDeliverySkipReason,
} from "@/inbox-items/deliveries";
import { inboxItemQuestion } from "@/questions/request";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";
import { buttonUserInputField } from "@/questions/user-input-request";
import { cutInboxItemTitle } from "@/inbox-items/subject-heads";
import {
  getInboxItem,
  isInboxItemOpen,
  ownerThreadId,
  type InboxItem,
} from "@/inbox-items/store";
import {
  inboxItemSnoozedBy,
  type SettledInboxSnooze,
} from "@/inbox-items/snoozes";
import { logInfo, runBestEffort, withSpan } from "@/chat/logging";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreads,
  juniorInboxItemDeliveries,
  juniorInboxItemThreads,
  juniorInboxItemSlackCards,
  juniorInboxItems,
} from "@/db/schema";
import { readNotificationPause } from "./pause";
import { notificationPreview } from "./preview";
import { isActiveInSlack } from "./slack";
import { readThreadTitle } from "./thread-title";
import { readThreadAccessFromSql } from "@/threads/access";
import {
  readPushConfig,
  sendPushNotificationToUser,
  type PushConfig,
  type PushNotificationKind,
  type PushNotificationQuestion,
} from "./push";
import { inboxItemHeadline } from "@/inbox-items/subject-heads";
import { reloadWidgets } from "./widget-push";

const SLACK_CARD_PUSH_DELAY_MS = 5 * 60_000;

const AUTOMATION_ALERT_PUSH_WINDOW_MS = 60 * 60_000;

const INBOX_ITEM_PUSH_TIMER_INDEX: TimerIndex = {
  batchSize: 100,
  key: "junior:inbox-items:push-due",
};

const pushTimerSchema = z.tuple([z.string(), z.string()]);

function pushTimerId(itemId: string, userId: string): string {
  return JSON.stringify([itemId, userId]);
}

async function scheduleInboxItemPushTimer(
  app: Pick<BaseContext, "config" | "state">,
  id: string,
  atMs: number,
): Promise<void> {
  const state = app.state;
  await state.connect();
  await updateTimerIndex(state, INBOX_ITEM_PUSH_TIMER_INDEX, {
    atMs,
    id,
    kind: "add",
  });
}

async function scheduleSlackCardPushes(
  app: Pick<BaseContext, "config" | "state">,
  db: JuniorDatabase,
  item: InboxItem,
): Promise<void> {
  const carded = await recordInboxItemSlackCard(db, {
    itemId: item.id,
    nowMs: Date.now(),
    userIds: item.assignees.map((assignee) => assignee.userId),
  });
  const pushed = await listInboxItemPushUserIds(db, item.id);
  /* oxlint-disable no-await-in-loop -- The timer index lock does not wait. */
  for (const [userId, cardedAtMs] of carded) {
    if (pushed.has(userId)) continue;
    await scheduleInboxItemPushTimer(
      app,
      pushTimerId(item.id, userId),
      cardedAtMs + SLACK_CARD_PUSH_DELAY_MS,
    );
  }
  /* oxlint-enable no-await-in-loop */
}

async function hasSlackCard(db: JuniorDatabase, itemId: string) {
  const rows = await db
    .select({ itemId: juniorInboxItemSlackCards.itemId })
    .from(juniorInboxItemSlackCards)
    .where(eq(juniorInboxItemSlackCards.itemId, itemId))
    .limit(1);
  return rows.length > 0;
}

async function isSnoozedBy(db: JuniorDatabase, itemId: string, userId: string) {
  const rows = await db
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(and(eq(juniorInboxItems.id, itemId), inboxItemSnoozedBy(userId)))
    .limit(1);
  return rows.length > 0;
}

async function skipReason(
  app: Pick<BaseContext, "config" | "state"> & SlackWorkspaceContext,
  db: JuniorDatabase,
  itemId: string,
  userId: string,
  nowMs: number,
): Promise<InboxItemDeliverySkipReason | undefined> {
  if (await isSnoozedBy(db, itemId, userId)) return "snoozed";
  return await readNotificationPause(app, db, userId, nowMs);
}

async function deliverPush(
  app: Pick<BaseContext, "config" | "state"> & SlackWorkspaceContext,
  args: {
    afterSlackCard?: boolean;
    config: PushConfig;
    db: JuniorDatabase;
    item: InboxItem;
    kind: PushNotificationKind;
    record: (input: {
      itemId: string;
      nowMs: number;
      skipReason: InboxItemDeliverySkipReason | undefined;
      userId: string;
    }) => Promise<boolean>;
    url: string;
    userId: string;
  },
): Promise<void> {
  const { db, item, userId } = args;
  const nowMs = Date.now();
  const reason =
    (await skipReason(app, db, item.id, userId, nowMs)) ??
    (args.afterSlackCard && (await isActiveInSlack(app, db, userId))
      ? "slack_active"
      : undefined);
  const recorded = await args.record({
    itemId: item.id,
    nowMs,
    skipReason: reason,
    userId,
  });
  if (!recorded) return;
  if (!(await isInboxItemOpen(db, item.id))) {
    await clearInboxItemDeliveries(db, [item.id], Date.now());
    return;
  }
  if (reason) {
    logInfo("notification.inbox_item.skipped", {
      "app.notification.skip_reason": reason,
    });
    return;
  }
  const question = pushQuestion(item);
  await sendPushNotificationToUser({
    config: args.config,
    db,
    kind: args.kind,
    payload: {
      ...(await pushText(app, db, item, userId)),
      ...(question ? { question } : undefined),
      tag: item.id,
      url: args.url,
    },
    userId,
  });
}

const LINK_LINE = /^https?:\/\/\S+$/gm;

async function visibleOwnerTitle(
  db: JuniorDatabase,
  item: InboxItem,
  userId: string,
): Promise<string | undefined> {
  const threadId = ownerThreadId(item);
  if (!threadId) return undefined;
  const access = await readThreadAccessFromSql(db, [threadId], { id: userId });
  return access.get(threadId)?.canViewPrivateContent
    ? await readThreadTitle(db, threadId)
    : undefined;
}

async function pushText(
  app: Pick<BaseContext, "config">,
  db: JuniorDatabase,
  item: InboxItem,
  userId: string,
): Promise<{ body: string; title: string }> {
  if (item.ask) {
    const name = item.subjectName ?? item.title;
    const text = notificationPreview(item.body.replace(LINK_LINE, ""));
    const threadTitle = await visibleOwnerTitle(db, item, userId);
    return {
      body: [name, threadTitle && `Thread: ${threadTitle}`, text]
        .filter(Boolean)
        .join("\n"),
      title: item.ask,
    };
  }
  const headline = inboxItemHeadline(item);
  const title =
    headline === cutInboxItemTitle(item.body)
      ? (inboxItemQuestion(item.request)?.fields[0]?.label ??
        app.config.bot.name)
      : headline;
  return { body: notificationPreview(item.body), title };
}

function pushQuestion(item: InboxItem): PushNotificationQuestion | undefined {
  const request = inboxItemQuestion(item.request);
  const field = request && buttonUserInputField(request);
  if (!field) return undefined;
  return {
    fieldId: field.id,
    options: field.options.map((option) => option.label),
  };
}

function pushesToAssignees(item: InboxItem) {
  return (
    item.kind === "action" &&
    !item.assignedToEveryone &&
    item.assignees.length > 0
  );
}

export async function syncInboxItemPush(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  itemId: string,
  options: { item?: InboxItem | undefined; slackWaited?: boolean } = {},
): Promise<void> {
  const config = readPushConfig(app);
  if (!config) return;
  await runBestEffort(
    async () => {
      const db = app.sql.db();
      const item = options.item ?? (await getInboxItem(db, itemId));
      if (!item) return;
      if (item.status !== "open") {
        await clearInboxItemDeliveries(db, [item.id], Date.now());
        return;
      }
      if (!pushesToAssignees(item)) return;
      const url = getDashboardInboxItemLink(app, item.id);
      if (!url) return;
      const userIds = item.assignees.map((assignee) => assignee.userId);
      if (!options.slackWaited && (await hasSlackCard(db, item.id))) {
        await scheduleSlackCardPushes(app, db, item);
        return;
      }
      await withSpan(
        "notification.inbox_item.push",
        "notification.inbox_item.push",
        {},
        async () => {
          const pushed = await listInboxItemPushUserIds(db, item.id);
          await mapBounded(
            userIds.filter((userId) => !pushed.has(userId)),
            (userId) =>
              deliverPush(app, {
                config,
                db,
                item,
                kind: "inbox_item",
                record: (input) => claimInboxItemPush(db, input),
                url,
                userId,
              }),
          );
        },
        { "app.inbox_item.id": item.id },
      );
    },
    "notification.inbox_item.push_failed",
    { "app.inbox_item.id": itemId },
  );
}

function wakePushUrl(
  app: Pick<BaseContext, "config">,
  item: InboxItem,
  userId: string,
): string | undefined {
  if (item.status !== "open" || item.assignedToEveryone) return undefined;
  if (!item.assignees.some((assignee) => assignee.userId === userId)) {
    return undefined;
  }
  if (item.kind === "action") return getDashboardInboxItemLink(app, item.id);
  const [threadId] = item.threadIds;
  if (item.subject.kind === INBOX_SUBJECT_KINDS.reply && threadId) {
    return getDashboardThreadLink(app, threadId);
  }
  return undefined;
}

export async function pushInboxSnoozeWakes(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  wakes: readonly SettledInboxSnooze[],
): Promise<void> {
  await reloadWidgets(
    app,
    wakes.map((wake) => wake.userId),
  );
  const config = readPushConfig(app);
  if (!config) return;
  await mapBounded(wakes, (wake) =>
    runBestEffort(
      async () => {
        const db = app.sql.db();
        const item = await getInboxItem(db, wake.inboxItemId);
        const url = item && wakePushUrl(app, item, wake.userId);
        if (!item || !url) return;
        await withSpan(
          "notification.inbox_item.push",
          "notification.inbox_item.push",
          {},
          () =>
            deliverPush(app, {
              config,
              db,
              item,
              kind: "wake",
              record: async (input) => {
                await recordRepeatInboxItemPush(db, {
                  ...input,
                  event: "wake",
                });
                return true;
              },
              url,
              userId: wake.userId,
            }),
          { "app.inbox_item.id": item.id },
        );
      },
      "notification.inbox_item.push_failed",
      { "app.inbox_item.id": wake.inboxItemId },
    ),
  );
}

export async function pushThreadInboxItemsNow(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  rootThreadId: string,
): Promise<void> {
  if (!readPushConfig(app)) return;
  await runBestEffort(
    async () => {
      const rows = await app.sql
        .db()
        .selectDistinct({ itemId: juniorInboxItemThreads.itemId })
        .from(juniorInboxItemThreads)
        .innerJoin(
          juniorThreads,
          eq(juniorThreads.threadId, juniorInboxItemThreads.threadId),
        )
        .innerJoin(
          juniorInboxItems,
          eq(juniorInboxItems.id, juniorInboxItemThreads.itemId),
        )
        .where(
          and(
            eq(juniorInboxItems.status, "open"),
            or(
              eq(juniorThreads.threadId, rootThreadId),
              eq(juniorThreads.rootThreadId, rootThreadId),
            ),
          ),
        );
      await mapBounded(rows, (row) =>
        syncInboxItemPush(app, row.itemId, { slackWaited: true }),
      );
    },
    "notification.inbox_item.push_failed",
    { "app.conversation.id": rootThreadId },
  );
}

export async function pushNewAutomationAlerts(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  nowMs: number,
): Promise<void> {
  if (!readPushConfig(app)) return;
  const db = app.sql.db();
  const alerts = await db
    .select({ id: juniorInboxItems.id })
    .from(juniorInboxItems)
    .where(
      and(
        eq(juniorInboxItems.status, "open"),
        eq(juniorInboxItems.ownerKind, "automation"),
        gte(
          juniorInboxItems.createdAt,
          new Date(nowMs - AUTOMATION_ALERT_PUSH_WINDOW_MS),
        ),
        notExists(
          db
            .select({ itemId: juniorInboxItemDeliveries.itemId })
            .from(juniorInboxItemDeliveries)
            .where(
              and(
                eq(juniorInboxItemDeliveries.itemId, juniorInboxItems.id),
                eq(juniorInboxItemDeliveries.channel, "push"),
              ),
            ),
        ),
      ),
    );
  await mapBounded(alerts, (alert) => syncInboxItemPush(app, alert.id));
}

async function pushAfterSlackCard(
  app: Pick<BaseContext, "config" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  db: JuniorDatabase,
  config: PushConfig,
  timerId: string,
  unassigned: Set<string>,
): Promise<void> {
  const [itemId, userId] = pushTimerSchema.parse(JSON.parse(timerId));
  await runBestEffort(
    async () => {
      const item = await getInboxItem(db, itemId);
      if (!item || item.status !== "open" || !pushesToAssignees(item)) return;
      if (!item.assignees.some((assignee) => assignee.userId === userId)) {
        unassigned.add(item.id);
        return;
      }
      const url = getDashboardInboxItemLink(app, item.id);
      if (!url) return;
      await withSpan(
        "notification.inbox_item.push",
        "notification.inbox_item.push",
        {},
        () =>
          deliverPush(app, {
            afterSlackCard: true,
            config,
            db,
            item,
            kind: "inbox_item",
            record: (input) => claimInboxItemPush(db, input),
            url,
            userId,
          }),
        { "app.inbox_item.id": item.id },
      );
    },
    "notification.inbox_item.push_failed",
    { "app.inbox_item.id": itemId },
  );
}

export async function runInboxItemPushTimers(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext,
  db: JuniorDatabase,
  nowMs: number,
): Promise<void> {
  const state = app.state;
  await state.connect();
  const timerIds = await updateTimerIndex(state, INBOX_ITEM_PUSH_TIMER_INDEX, {
    kind: "claim",
    nowMs,
  });
  if (timerIds.length === 0) return;
  const config = readPushConfig(app);
  const unassigned = new Set<string>();
  if (config) {
    await mapBounded(timerIds, (id) =>
      pushAfterSlackCard(app, db, config, id, unassigned),
    );
  }
  /* oxlint-disable no-await-in-loop -- The timer index lock does not wait. */
  for (const id of timerIds) {
    await updateTimerIndex(state, INBOX_ITEM_PUSH_TIMER_INDEX, {
      id,
      kind: "remove",
    });
  }
  for (const itemId of unassigned) {
    await runBestEffort(
      async () => {
        const item = await getInboxItem(db, itemId);
        if (
          item?.status === "open" &&
          pushesToAssignees(item) &&
          (await hasSlackCard(db, item.id))
        ) {
          await scheduleSlackCardPushes(app, db, item);
        }
      },
      "notification.inbox_item.push_failed",
      { "app.inbox_item.id": itemId },
    );
  }
  /* oxlint-enable no-await-in-loop */
}
