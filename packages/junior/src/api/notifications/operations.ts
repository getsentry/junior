import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { logInfo } from "@/chat/logging";
import { isPausedBySlack } from "@/chat/notifications/slack";
import {
  deletePushDevice,
  deletePushToken,
  listPushDevices,
  readNotificationSchedule,
  saveNotificationSchedule,
  savePushToken,
} from "@/chat/notifications/store";
import {
  readPushConfig,
  sendPushNotificationToUser,
} from "@/chat/notifications/push";
import { resolveNotificationTimezone } from "@/chat/notifications/timezone";
import { readWebPushConfig } from "@/chat/notifications/web-push";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  type OperationServices,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "@/operations/operation";
import {
  apnsTokenBodySchema,
  apnsTokenDeleteBodySchema,
  notificationScheduleSchema,
  notificationSettingsSchema,
  pushDeviceParamsSchema,
  pushSubscriptionBodySchema,
  pushSubscriptionDeleteBodySchema,
  testNotificationResponseSchema,
  type NotificationSettings,
} from "../schema/notification";

async function readSettings(
  app: Pick<AppContext, "config" | "slackWorkspace" | "sql" | "state">,
  userId: string,
): Promise<NotificationSettings> {
  const db = app.sql.db();
  const nowMs = Date.now();
  const schedule = await readNotificationSchedule(db, userId);
  const [{ source, timezone }, devices, slackPausedNow] = await Promise.all([
    resolveNotificationTimezone(app, { db, nowMs, schedule, userId }),
    listPushDevices(db, userId),
    isPausedBySlack(app, db, userId, nowMs),
  ]);
  const config = readWebPushConfig(app);
  return {
    ...(config ? { publicKey: config.publicKey } : undefined),
    devices,
    schedule,
    slackPausedNow,
    timezone,
    timezoneSource: source,
  };
}

export const getNotificationSettingsOperation = defineOperation({
  name: "getNotificationSettings",
  description:
    "Read your push notification settings: your notification hours, their timezone, and the browsers and iOS devices that get them.",
  input: z.object({}),
  output: notificationSettingsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => await readSettings(app, viewer.id),
  api: { method: "GET", path: "/api/notifications" },
});

export const saveNotificationScheduleOperation = defineOperation({
  name: "saveNotificationSchedule",
  description:
    "Save when you get push notifications: your notification hours, and whether replies push.",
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
    await savePushToken(
      app.sql.db(),
      viewer.id,
      { kind: "web", endpoint, keys },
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
    await deletePushToken(app.sql.db(), viewer.id, {
      kind: "web",
      address: endpoint,
    });
    logInfo("notification.subscription.deleted");
    return await readSettings(app, viewer.id);
  },
  api: { method: "DELETE", path: "/api/notifications/subscriptions" },
});

export const saveApnsTokenOperation = defineOperation({
  name: "saveApnsToken",
  description:
    "Save an Apple push token for notifications, widget reloads, or Live Activity starts.",
  input: apnsTokenBodySchema,
  output: notificationSettingsSchema,
  annotations: writeAnnotations,
  run: async (viewer, token, { app }: OperationServices<AppContext>) => {
    const { apns } = app;
    if (!apns) {
      throwApiError(503, "Apple push notifications are not configured.");
    }
    if (
      token.bundleId !== apns.topic &&
      !token.bundleId.startsWith(`${apns.topic}.`)
    ) {
      throwApiError(
        400,
        `The bundle ID must be ${apns.topic} or start with it.`,
      );
    }
    await savePushToken(app.sql.db(), viewer.id, token, Date.now());
    logInfo("notification.subscription.saved");
    return await readSettings(app, viewer.id);
  },
  api: { method: "POST", path: "/api/notifications/apns-tokens" },
});

export const deleteApnsTokenOperation = defineOperation({
  name: "deleteApnsToken",
  description: "Delete an Apple push token.",
  input: apnsTokenDeleteBodySchema,
  output: notificationSettingsSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { kind, token }, { app }) => {
    await deletePushToken(app.sql.db(), viewer.id, { kind, address: token });
    logInfo("notification.subscription.deleted");
    return await readSettings(app, viewer.id);
  },
  api: { method: "DELETE", path: "/api/notifications/apns-tokens" },
});

export const deletePushDeviceOperation = defineOperation({
  name: "deletePushDevice",
  description:
    "Stop sending your push notifications to one of your browsers or iOS devices.",
  input: pushDeviceParamsSchema,
  output: notificationSettingsSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { id }, { app }) => {
    await deletePushDevice(app.sql.db(), viewer.id, id);
    logInfo("notification.subscription.deleted");
    return await readSettings(app, viewer.id);
  },
  api: { method: "DELETE", path: "/api/notifications/devices/:id" },
});

export const sendTestNotificationOperation = defineOperation({
  name: "sendTestNotification",
  description: "Send a test push notification to each of your browsers.",
  input: z.object({}),
  output: testNotificationResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, _input, { app }: OperationServices<AppContext>) => {
    const config = readPushConfig(app);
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
  saveApnsTokenOperation,
  deleteApnsTokenOperation,
  deletePushDeviceOperation,
  sendTestNotificationOperation,
];
