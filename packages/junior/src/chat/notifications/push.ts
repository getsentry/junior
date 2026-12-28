import type { BaseContext } from "@/base-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { JuniorDatabase } from "@/db/db";
import { listClearedInboxItemPushes } from "@/inbox-items/deliveries";
import { logInfo } from "@/chat/logging";
import { mapBounded } from "@/fan-out";
import type { ApnsClient } from "./apns";
import {
  deletePushTokensById,
  listPushTokens,
  NOTIFICATION_TOKEN_KINDS,
  type StoredApnsToken,
  type StoredWebPushToken,
} from "./store";
import { readWebPushConfig, sendWebPush, type WebPushConfig } from "./web-push";

export interface PushConfig {
  apns?: ApnsClient;
  web?: WebPushConfig;
}

export interface PushNotificationQuestion {
  fieldId: string;
  options: string[];
}

export interface PushNotificationPayload {
  body: string;
  close?: string[];
  question?: PushNotificationQuestion;
  tag: string;
  title: string;
  url: string;
}

export type PushNotificationKind = "inbox_item" | "reply" | "test" | "wake";

export type PushOutcome = "delivered" | "failed" | "gone";

export interface PushNotificationResult {
  delivered: number;
  devices: number;
  failed: number;
  removed: number;
}

const CLOSE_WINDOW_MS = 12 * 60 * 60 * 1000;

export function readPushConfig(
  app: NotificationsContext & Pick<BaseContext, "config">,
): PushConfig | undefined {
  const web = readWebPushConfig(app);
  const { apns } = app;
  if (!web && !apns) return undefined;
  return {
    ...(web ? { web } : undefined),
    ...(apns ? { apns } : undefined),
  };
}

function apnsAlertBody(payload: PushNotificationPayload): string {
  return JSON.stringify({
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: "default",
      ...(payload.question || payload.close
        ? { "mutable-content": 1 }
        : undefined),
    },
    tag: payload.tag,
    url: payload.url,
    ...(payload.close ? { close: payload.close } : undefined),
    ...(payload.question ? { question: payload.question } : undefined),
  });
}

async function sendApnsAlerts(
  apns: ApnsClient,
  devices: readonly StoredApnsToken[],
  payload: PushNotificationPayload,
): Promise<PushOutcome[]> {
  const body = apnsAlertBody(payload);
  return await mapBounded(devices, (device) =>
    apns.send({
      body,
      collapseId: payload.tag,
      deviceToken: device.token,
      environment: device.environment,
      pushType: "alert",
      topic: device.bundleId,
    }),
  );
}

export async function sendPushNotificationToUser(args: {
  config: PushConfig;
  db: JuniorDatabase;
  kind: PushNotificationKind;
  payload: PushNotificationPayload;
  userId: string;
}): Promise<PushNotificationResult> {
  const { config, db, userId } = args;
  const close = await listClearedInboxItemPushes(
    db,
    userId,
    Date.now() - CLOSE_WINDOW_MS,
  );
  const payload = close.length > 0 ? { ...args.payload, close } : args.payload;
  const devices = await listPushTokens(db, userId, NOTIFICATION_TOKEN_KINDS);
  const web = config.web
    ? devices.filter(
        (device): device is StoredWebPushToken => device.kind === "web",
      )
    : [];
  const apns =
    config.apns && args.kind !== "reply"
      ? devices.filter(
          (device): device is StoredApnsToken => device.kind === "apns",
        )
      : [];
  const [webOutcomes, apnsOutcomes] = await Promise.all([
    config.web
      ? sendWebPush({ config: config.web, devices: web, payload })
      : [],
    config.apns ? sendApnsAlerts(config.apns, apns, payload) : [],
  ]);
  const sent = [...web, ...apns];
  const outcomes = [...webOutcomes, ...apnsOutcomes];
  await deletePushTokensById(
    db,
    sent
      .filter((_, index) => outcomes[index] === "gone")
      .map((device) => device.id),
  );
  const result: PushNotificationResult = {
    delivered: outcomes.filter((outcome) => outcome === "delivered").length,
    devices: outcomes.length,
    failed: outcomes.filter((outcome) => outcome === "failed").length,
    removed: outcomes.filter((outcome) => outcome === "gone").length,
  };
  logInfo("notification.push.sent", {
    "app.notification.kind": args.kind,
    "app.notification.devices": result.devices,
    "app.notification.delivered": result.delivered,
    "app.notification.failed": result.failed,
    "app.notification.removed": result.removed,
  });
  return result;
}
