import type { JuniorDatabase } from "@/db/db";
import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { logInfo } from "@/chat/logging";
import {
  deletePushSubscription,
  listPushSubscriptions,
  readNotificationSchedule,
  saveNotificationSchedule,
  savePushSubscription,
} from "@/chat/notifications/store";
import { isPausedBySlack } from "@/chat/notifications/slack";
import { resolveNotificationTimezone } from "@/chat/notifications/timezone";
import {
  readWebPushConfig,
  sendPushNotificationToUser,
} from "@/chat/notifications/web-push";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { jsonResponse, throwApiError } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  notificationScheduleSchema,
  notificationSettingsSchema,
  pushSubscriptionBodySchema,
  pushSubscriptionDeleteBodySchema,
  testNotificationResponseSchema,
  type NotificationSettings,
} from "../schema/notification";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";

async function readSettings(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  db: JuniorDatabase,
  userId: string,
): Promise<NotificationSettings> {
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

async function settingsResponse(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  db: JuniorDatabase,
  userId: string,
): Promise<Response> {
  return jsonResponse(
    notificationSettingsSchema,
    await readSettings(app, db, userId),
  );
}

/**
 * Create authenticated routes for the viewer's push notifications: browser
 * subscriptions, notification hours, and a test notification.
 */
export function createNotificationRoutes(options: {
  agentName: string;
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const { agentName } = options;
  const app = new Hono<JuniorApiEnv>();

  app.get("/", requireViewer, async (context) =>
    settingsResponse(
      options.app,
      options.app.sql.db(),
      context.get("viewer").id,
    ),
  );

  app.put(
    "/schedule",
    requireViewer,
    validateRequest("json", notificationScheduleSchema, "Invalid schedule."),
    async (context) => {
      const viewer = context.get("viewer");
      const saved = await saveNotificationSchedule(
        options.app.sql.db(),
        viewer.id,
        context.req.valid("json"),
        Date.now(),
      );
      if (!saved) throwApiError(404, "User not found.");
      return await settingsResponse(
        options.app,
        options.app.sql.db(),
        viewer.id,
      );
    },
  );

  app.post(
    "/subscriptions",
    requireViewer,
    validateRequest(
      "json",
      pushSubscriptionBodySchema,
      "Invalid subscription.",
    ),
    async (context) => {
      if (!readWebPushConfig(options.app)) {
        throwApiError(503, "Push notifications are not configured.");
      }
      const viewer = context.get("viewer");
      const { endpoint, keys } = context.req.valid("json");
      await savePushSubscription(
        options.app.sql.db(),
        viewer.id,
        { endpoint, keys },
        Date.now(),
      );
      logInfo("notification.subscription.saved");
      return await settingsResponse(
        options.app,
        options.app.sql.db(),
        viewer.id,
      );
    },
  );

  app.delete(
    "/subscriptions",
    requireViewer,
    validateRequest(
      "json",
      pushSubscriptionDeleteBodySchema,
      "Invalid subscription.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      await deletePushSubscription(
        options.app.sql.db(),
        viewer.id,
        context.req.valid("json").endpoint,
      );
      logInfo("notification.subscription.deleted");
      return await settingsResponse(
        options.app,
        options.app.sql.db(),
        viewer.id,
      );
    },
  );

  // A test ignores notification hours, so a user can check a device any time.
  app.post("/test", requireViewer, async (context) => {
    const config = readWebPushConfig(options.app);
    if (!config) throwApiError(503, "Push notifications are not configured.");
    const result = await sendPushNotificationToUser({
      config,
      db: options.app.sql.db(),
      kind: "test",
      payload: {
        body: "Notifications work on this device.",
        tag: "junior-test",
        title: agentName,
        url: getDashboardSettingsLink(options.app) ?? "/",
      },
      userId: context.get("viewer").id,
    });
    return jsonResponse(testNotificationResponseSchema, {
      delivered: result.delivered,
    });
  });

  return app;
}
