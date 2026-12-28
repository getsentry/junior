import type { NotificationsContext } from "@/chat/notifications/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import { isTurnReplyMessage } from "@/threads/turn-replies";
import type {
  PluginRunContext,
  PluginTaskContext,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads, juniorIdentities } from "@/db/schema";
import { projectThreadMessages } from "@/threads/message-projection";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import type { CoreRegistration } from "@/chat/core-hooks/core-registration";
import {
  pushNewAutomationAlerts,
  pushInboxSnoozeWakes,
  pushThreadInboxItemsNow,
  runInboxItemPushTimers,
  syncInboxItemPush,
} from "@/chat/notifications/inbox-item-push";
import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import {
  clearInboxItemDeliveries,
  recordRepeatInboxItemPush,
} from "@/inbox-items/deliveries";
import {
  closeHandledReplyNotices,
  closeReadReplyNotice,
  closeWaitingReplyNotice,
  hasReadLatestReply,
  upsertReplyNotice,
} from "@/chat/notifications/reply-notice";
import { isInboxItemOpen } from "@/inbox-items/store";
import { isThreadWaitingOnUser } from "@/inbox-items/waiting";
import type { ThreadMessage } from "@/threads/thread-state";
import { logException, setSpanAttributes } from "@/chat/logging";
import { findUserByEmailFromSql } from "@/chat/identities/viewer";
import { mapBounded } from "@/fan-out";
import { notifyFailedTurn } from "./failed-turn-task";
import { reloadWidgets } from "./widget-push";
import { readNotificationPause } from "./pause";
import { notificationPreview } from "./preview";
import { readNotificationSchedule } from "./store";
import { recordSentPush, recordSkippedPush } from "./task-outcome";
import { readThreadTitle } from "./thread-title";
import {
  readPushConfig,
  sendPushNotificationToUser,
  type PushNotificationPayload,
} from "./push";

async function readTurnReply(
  app: Pick<ThreadsContext, "stores">,
  run: PluginRunContext,
): Promise<ThreadMessage | undefined> {
  const history = await app.stores.events.loadMessageHistory(run.threadId);
  const replyIds = new Set(
    history.events.flatMap((event) =>
      event.data.type === "message" && isTurnReplyMessage(event, run.runId)
        ? [event.data.messageId]
        : [],
    ),
  );
  return projectThreadMessages(history)
    .filter((message) => replyIds.has(message.id))
    .at(-1);
}

async function starterUserId(
  app: Pick<BaseContext, "state">,
  db: JuniorDatabase,
  run: PluginRunContext,
): Promise<string | undefined> {
  const [root] = await db
    .select({ userId: juniorIdentities.userId })
    .from(juniorThreads)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreads.actorIdentityId),
    )
    .where(eq(juniorThreads.threadId, run.threadId))
    .limit(1);
  if (root?.userId) return root.userId;
  if (run.actorUserId) return run.actorUserId;
  if (run.actor?.platform !== "web" || !run.actor.email) return undefined;
  return (await findUserByEmailFromSql(app, db, run.actor.email))?.id;
}

async function notifyReply(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext &
    Pick<ThreadsContext, "stores">,
  context: PluginTaskContext,
): Promise<void> {
  const run = await context.run.load();
  if (run.locationId) return recordSkippedPush("reply", "has_location");
  if (
    run.source.kind === "event" &&
    run.source.namespace !== CORE_EVENT_NAMESPACE
  ) {
    return recordSkippedPush("reply", "provider_event");
  }
  const reply = await readTurnReply(app, run);
  if (!reply) return recordSkippedPush("reply", "no_reply");
  const db = context.db as JuniorDatabase;
  const userId = await starterUserId(app, db, run);
  if (!userId) return recordSkippedPush("reply", "no_user");

  if (await hasReadLatestReply(db, run.threadId, userId)) {
    await closeReadReplyNotice(db, {
      threadId: run.threadId,
      nowMs: Date.now(),
      userId,
    });
    return recordSkippedPush("reply", "read");
  }

  if (await isThreadWaitingOnUser(db, run.threadId, userId)) {
    await closeWaitingReplyNotice(db, {
      threadId: run.threadId,
      nowMs: Date.now(),
      userId,
    });
    return recordSkippedPush("reply", "waiting");
  }

  const title =
    (await readThreadTitle(db, run.threadId)) ?? app.config.bot.name;
  const body = notificationPreview(reply.text) || "New reply";
  const itemId = await upsertReplyNotice(app, db, {
    body,
    threadId: run.threadId,
    nowMs: Date.now(),
    starterUserId: userId,
    turnId: run.runId,
  });

  const config = readPushConfig(app);
  if (!config) return recordSkippedPush("reply", "not_configured");
  const url = getDashboardThreadLink(app, run.threadId);
  if (!url) return recordSkippedPush("reply", "no_dashboard");
  const schedule = await readNotificationSchedule(db, userId);
  if (schedule.pushReplies === false) {
    return recordSkippedPush("reply", "replies_off");
  }
  const nowMs = Date.now();
  const pause = await readNotificationPause(app, db, userId, nowMs);
  await recordRepeatInboxItemPush(db, {
    event: "reply",
    itemId,
    nowMs,
    skipReason: pause,
    userId,
  });
  if (pause) return recordSkippedPush("reply", pause);
  if (!(await isInboxItemOpen(db, itemId))) {
    await clearInboxItemDeliveries(db, [itemId], Date.now());
    return recordSkippedPush("reply", "read");
  }

  const payload: PushNotificationPayload = { body, tag: itemId, title, url };
  const result = await sendPushNotificationToUser({
    config,
    db,
    kind: "reply",
    payload,
    userId,
  });
  recordSentPush(result);
  const replyLagMs = Date.now() - run.completedAtMs;
  if (replyLagMs >= 0) {
    setSpanAttributes({
      "app.notification.reply_lag_ms": Math.round(replyLagMs),
    });
  }
}

export const NOTIFICATIONS_REGISTRATION_NAME = "notifications";

export function notificationsRegistration(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext &
    Pick<ThreadsContext, "stores">,
): CoreRegistration {
  const hasPush = readPushConfig(app) !== undefined;
  return {
    manifest: {
      name: NOTIFICATIONS_REGISTRATION_NAME,
      displayName: "Notifications",
      description: "Push notifications for dashboard replies and failed Turns",
    },
    coreHooks: {
      threadDeliveryChanged: async ({ thread }) =>
        await pushThreadInboxItemsNow(app, thread.threadId),
      automations: {
        runEnded: async ({ creatorUserId }) =>
          await reloadWidgets(app, [creatorUserId]),
      },
      inboxItems: {
        async changed(itemIds) {
          await mapBounded(itemIds, (itemId) => syncInboxItemPush(app, itemId));
        },
        handled: async (handled) =>
          await closeHandledReplyNotices(app.sql.db(), handled),
        woken: async (wakes) => await pushInboxSnoozeWakes(app, wakes),
      },
      threadRead: async (db, read) => await closeReadReplyNotice(db, read),
      ...(hasPush
        ? {
            async heartbeat(nowMs: number) {
              try {
                await runInboxItemPushTimers(app, app.sql.db(), nowMs);
              } catch (error) {
                logException(error, "inbox_item_push.heartbeat.failed");
              }
              try {
                await pushNewAutomationAlerts(app, nowMs);
              } catch (error) {
                logException(error, "automation_alert_push.heartbeat.failed");
              }
            },
          }
        : undefined),
    },
    ...(hasPush
      ? {
          tasks: {
            notifyReply: {
              async run(context: PluginTaskContext) {
                await notifyReply(app, context);
              },
            },
            notifyFailedTurn: {
              trigger: "turn_ended",
              async run(context: PluginTaskContext) {
                await notifyFailedTurn(app, context);
              },
            },
          },
        }
      : undefined),
  };
}
