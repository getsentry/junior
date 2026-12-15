import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { logInfo } from "@/chat/logging";
import { isPausedBySlack } from "@/chat/notifications/slack";
import {
  deletePushSubscription,
  listPushSubscriptions,
  readNotificationSchedule,
  saveNotificationSchedule,
  savePushSubscription,
} from "@/chat/notifications/store";
import { resolveNotificationTimezone } from "@/chat/notifications/timezone";
import {
  readWebPushConfig,
  sendPushNotificationToUser,
} from "@/chat/notifications/web-push";
import { throwApiError } from "../http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "../operation";
import {
  notificationScheduleSchema,
  notificationSettingsSchema,
  pushSubscriptionBodySchema,
  pushSubscriptionDeleteBodySchema,
  testNotificationResponseSchema,
  type NotificationSettings,
} from "../schema/notification";

async function readSettings(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  userId: string,
): Promise<NotificationSettings> {
  const db = app.sql.db();
  const nowMs = Date.now();
  const schedule = await readNotificationSchedule(db, userId);
  const [{ source, timezone }, subscriptions, slackPausedNow] =
    await Promise.all([
      resolveNotificationTimezone(app, { db, nowMs, schedule, userId }),
      listPushSubscriptions(db, userId),
      isPausedBySlack(app, db, userId, nowMs),
    ]);
  const config = readWebPushConfig(app);
  return {
    ...(config ? { publicKey: config.publicKey } : undefined),
    deviceCount: subscriptions.length,
    schedule,
    slackPausedNow,
    timezone,
    timezoneSource: source,
  };
}

export const getNotificationSettingsOperation = defineOperation({
  name: "getNotificationSettings",
  description:
    "Read your push notification settings: your notification hours, their timezone, and how many browsers get them.",
  input: z.object({}),
  output: notificationSettingsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => await readSettings(app, viewer.id),
  api: { method: "GET", path: "/api/notifications" },
});

export const saveNotificationScheduleOperation = defineOperation({
  name: "saveNotificationSchedule",
  description: "Save the hours when you get push notifications.",
  input: notificationScheduleSchema,
  output: notificationSettingsSchema,
  annotations: writeAnnotations,
  run: async (viewer, schedule, { app }) => {
    const saved = await saveNotificationSchedule(
      app.sql.db(),
      viewer.id,
      schedule,
      Date.now(),
    );
    if (!saved) throwApiError(404, "User not found.");
    return await readSettings(app, viewer.id);
  },
  api: { method: "PUT", path: "/api/notifications/schedule" },
});

export const savePushSubscriptionOperation = defineOperation({
  name: "savePushSubscription",
  description: "Send your push notifications to one more browser.",
  input: pushSubscriptionBodySchema,
  output: notificationSettingsSchema,
  annotations: writeAnnotations,
  run: async (viewer, { endpoint, keys }, { app }) => {
    if (!readWebPushConfig(app)) {
      throwApiError(503, "Push notifications are not configured.");
    }
    await savePushSubscription(
      app.sql.db(),
      viewer.id,
      { endpoint, keys },
      Date.now(),
    );
    logInfo("notification.subscription.saved");
    return await readSettings(app, viewer.id);
  },
  api: { method: "POST", path: "/api/notifications/subscriptions" },
});

export const deletePushSubscriptionOperation = defineOperation({
  name: "deletePushSubscription",
  description: "Stop sending your push notifications to one browser.",
  input: pushSubscriptionDeleteBodySchema,
  output: notificationSettingsSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { endpoint }, { app }) => {
    await deletePushSubscription(app.sql.db(), viewer.id, endpoint);
    logInfo("notification.subscription.deleted");
    return await readSettings(app, viewer.id);
  },
  api: { method: "DELETE", path: "/api/notifications/subscriptions" },
});

export const sendTestNotificationOperation = defineOperation({
  name: "sendTestNotification",
  description: "Send a test push notification to each of your browsers.",
  input: z.object({}),
  output: testNotificationResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, _input, { app }) => {
    const config = readWebPushConfig(app);
    if (!config) throwApiError(503, "Push notifications are not configured.");
    const result = await sendPushNotificationToUser({
      config,
      db: app.sql.db(),
      kind: "test",
      payload: {
        body: "Notifications work on this device.",
        tag: "junior-test",
        title: app.config.bot.name,
        url: getDashboardSettingsLink(app) ?? "/",
      },
      userId: viewer.id,
    });
    return { delivered: result.delivered };
  },
  api: { method: "POST", path: "/api/notifications/test" },
});

export const notificationOperations: readonly SignedInOperation[] = [
  getNotificationSettingsOperation,
  saveNotificationScheduleOperation,
  savePushSubscriptionOperation,
  deletePushSubscriptionOperation,
  sendTestNotificationOperation,
];
