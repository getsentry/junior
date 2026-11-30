import type {
  PluginRegistration,
  PluginRunContext,
  PluginTaskContext,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversations, juniorIdentities } from "@/db/schema";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import type { AppContext } from "@/app/context-types";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import {
  clearInboxItemDeliveries,
  recordRepeatInboxItemPush,
} from "@/chat/inbox-items/deliveries";
import {
  closeReadReplyNotice,
  closeWaitingReplyNotice,
  hasReadLatestReply,
  upsertReplyNotice,
} from "@/chat/inbox-items/reply-notice";
import { isInboxItemOpen } from "@/chat/inbox-items/store";
import { isConversationWaitingOnUser } from "@/chat/inbox-items/waiting";
import type { ConversationMessage } from "@/chat/state/conversation";
import { logInfo, setSpanAttributes } from "@/chat/logging";
import { findUserByEmailFromSql } from "@/chat/plugins/viewer";
import { readNotificationPause } from "./pause";
import { notificationPreview } from "./preview";
import {
  readWebPushConfig,
  sendPushNotificationToUser,
  type PushNotificationPayload,
} from "./web-push";
import { getChatConfig } from "@/chat/config";

/**
 * Return the stored reply of the Turn: the text that the person sees. The
 * run transcript has the raw model text, which can be a no-reply marker.
 */
async function readTurnReply(
  app: Pick<AppContext, "stores">,
  run: PluginRunContext,
): Promise<ConversationMessage | undefined> {
  const prefix = `${run.runId}:assistant:`;
  const messages = projectConversationMessages(
    await app.stores.events.loadMessageHistory(run.conversationId),
  );
  return messages
    .filter(
      (message) =>
        message.role === "assistant" && message.id.startsWith(prefix),
    )
    .at(-1);
}

/**
 * Return the starter: the User of the root's actor. Only a root runs
 * session tasks, so the run's Conversation is the root. A root from before
 * Conversations stored their actor has none, so the Actor of the run, who
 * sent the message, stands in. A dashboard Actor carries the verified
 * sign-in email, so read its user by that email.
 */
async function starterUserId(
  app: Pick<AppContext, "state">,
  db: JuniorDatabase,
  run: PluginRunContext,
): Promise<string | undefined> {
  const [root] = await db
    .select({ userId: juniorIdentities.userId })
    .from(juniorConversations)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorConversations.actorIdentityId),
    )
    .where(eq(juniorConversations.conversationId, run.conversationId))
    .limit(1);
  if (root?.userId) return root.userId;
  if (run.actorUserId) return run.actorUserId;
  if (run.actor?.platform !== "web" || !run.actor.email) return undefined;
  return (await findUserByEmailFromSql(app, db, run.actor.email))?.id;
}

async function readConversationTitle(
  db: JuniorDatabase,
  conversationId: string,
): Promise<string | undefined> {
  const rows = await db
    .select({ title: juniorConversations.title })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId))
    .limit(1);
  return rows[0]?.title?.trim() || undefined;
}

type SkipReason =
  | "has_location"
  | "no_dashboard"
  | "no_reply"
  | "no_user"
  | "not_configured"
  | "outside_hours"
  | "provider_event"
  | "read"
  | "slack_paused"
  | "waiting";

function skip(reason: SkipReason): void {
  setSpanAttributes({
    "app.notification.outcome": "skipped",
    "app.notification.skip_reason": reason,
  });
  logInfo("notification.reply.skipped", {
    "app.notification.skip_reason": reason,
  });
}

/**
 * Turn the reply of a finished Turn into the reply notice of its starter,
 * and push the notice to them.
 *
 * Only Conversations without a Location qualify. A Conversation with a
 * Location, such as a Slack thread, already notifies people there. A Turn
 * that a provider Event started, such as a pull request review, adds no
 * notice: the Event goes to the agent and takes no attention. A core Event,
 * such as a child agent's update, still does: its reply can be the result
 * that the starter waits for.
 */
async function notifyReply(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "state" | "stores"
  >,
  context: PluginTaskContext,
): Promise<void> {
  const run = await context.run.load();
  if (run.locationId) return skip("has_location");
  if (
    run.source.kind === "event" &&
    run.source.namespace !== CORE_EVENT_NAMESPACE
  ) {
    return skip("provider_event");
  }
  const reply = await readTurnReply(app, run);
  if (!reply) return skip("no_reply");
  const db = context.db as JuniorDatabase;
  const userId = await starterUserId(app, db, run);
  if (!userId) return skip("no_user");

  // A starter who watched the reply arrive has read it already. Their read
  // came before the notice, so it closes the open one now.
  if (await hasReadLatestReply(db, run.conversationId, userId)) {
    await closeReadReplyNotice(db, {
      conversationId: run.conversationId,
      nowMs: Date.now(),
      userId,
    });
    return skip("read");
  }

  // An open action that waits on the starter, such as a question card or a
  // review request, already has their attention. The check reads the wait
  // as "Waiting on you" does, so the two agree.
  if (await isConversationWaitingOnUser(db, run.conversationId, userId)) {
    await closeWaitingReplyNotice(db, {
      conversationId: run.conversationId,
      nowMs: Date.now(),
      userId,
    });
    return skip("waiting");
  }

  // The notice and the push hold only a short plain-text preview. Logs
  // hold only counts.
  const title =
    (await readConversationTitle(db, run.conversationId)) ??
    getChatConfig().bot.userName;
  const body = notificationPreview(reply.text) || "New reply";
  const itemId = await upsertReplyNotice(db, {
    body,
    conversationId: run.conversationId,
    nowMs: Date.now(),
    starterUserId: userId,
    title,
    turnId: run.runId,
  });

  const config = readWebPushConfig();
  if (!config) return skip("not_configured");
  const url = getDashboardConversationLink(run.conversationId);
  if (!url) return skip("no_dashboard");
  const nowMs = Date.now();
  const pause = await readNotificationPause(app, db, userId, nowMs);
  await recordRepeatInboxItemPush(db, {
    event: "reply",
    itemId,
    nowMs,
    skipReason: pause,
    userId,
  });
  if (pause) return skip(pause);
  // The starter can read the reply before the record. That close cleared
  // no row, so clear it now and send nothing.
  if (!(await isInboxItemOpen(db, itemId))) {
    await clearInboxItemDeliveries(db, [itemId], Date.now());
    return skip("read");
  }

  // The notice's tag replaces the push of an earlier reply on the device,
  // and the push goes away when the starter reads the reply.
  const payload: PushNotificationPayload = { body, tag: itemId, title, url };
  const result = await sendPushNotificationToUser({
    config,
    db,
    kind: "reply",
    payload,
    userId,
  });
  // The wait that the user sees: from the completed Turn to the end of the
  // pushes. A queued task can run on another host, so a negative value is
  // clock skew and is left out.
  const replyLagMs = Date.now() - run.completedAtMs;
  setSpanAttributes({
    "app.notification.outcome": "sent",
    "app.notification.devices": result.devices,
    "app.notification.delivered": result.delivered,
    "app.notification.failed": result.failed,
    "app.notification.removed": result.removed,
    ...(replyLagMs >= 0
      ? { "app.notification.reply_lag_ms": Math.round(replyLagMs) }
      : undefined),
  });
}

/** The registration name of this core feature. */
export const NOTIFICATIONS_REGISTRATION_NAME = "notifications";

/** Core task that sends reply notifications to installed dashboard apps. */
export function notificationsTaskRegistration(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "state" | "stores"
  >,
): PluginRegistration {
  return {
    manifest: {
      name: NOTIFICATIONS_REGISTRATION_NAME,
      displayName: "Notifications",
      description: "Push notifications for dashboard replies",
    },
    tasks: {
      notifyReply: {
        async run(context) {
          await notifyReply(app, context);
        },
      },
    },
  };
}
