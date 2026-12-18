import { mapBounded } from "@/fan-out";
import { listClearedInboxItemPushes } from "@/inbox/deliveries";
import webPush, { WebPushError } from "web-push";
import type { JuniorDatabase } from "@/db/db";
import { logInfo, logWarn, setSpanStatus, withSpan } from "@/chat/logging";
import {
  deletePushTokensById,
  listPushTokens,
  type StoredWebPushToken,
} from "./store";
import type { AppContext } from "@/app/context-types";

export interface WebPushConfig {
  privateKey: string;
  publicKey: string;
  subject: string;
}

export interface PushNotificationPayload {
  body: string;
  close?: string[];
  tag: string;
  title: string;
  url: string;
}

const PUSH_TTL_SECONDS = 12 * 60 * 60;
const PUSH_TIMEOUT_MS = 10_000;

function subjectFromBaseUrl(
  app: Pick<AppContext, "config">,
): string | undefined {
  const { baseUrl } = app.config.deployment;
  if (!baseUrl) return undefined;
  return baseUrl.startsWith("https://") || baseUrl.startsWith("http://")
    ? baseUrl
    : `https://${baseUrl}`;
}

function isVapidSubject(subject: string): boolean {
  return subject.startsWith("https://") || subject.startsWith("mailto:");
}

export function readWebPushConfig(
  app: Pick<AppContext, "config">,
): WebPushConfig | undefined {
  const {
    privateKey,
    publicKey,
    subject: configuredSubject,
  } = app.config.webPush;
  if (!publicKey || !privateKey) return undefined;
  const subject = configuredSubject || subjectFromBaseUrl(app);
  if (!subject || !isVapidSubject(subject)) return undefined;
  return { privateKey, publicKey, subject };
}

export type PushNotificationKind = "inbox_item" | "reply" | "test" | "wake";

export interface PushNotificationResult {
  delivered: number;
  devices: number;
  failed: number;
  removed: number;
}

type PushOutcome = "delivered" | "failed" | "gone";

function pushErrorType(error: unknown): string {
  if (error instanceof WebPushError) return `http_${error.statusCode}`;
  return error instanceof Error ? error.name : "unknown";
}

async function sendToDevice(
  subscription: StoredWebPushToken,
  body: string,
  config: WebPushConfig,
): Promise<PushOutcome> {
  const serverAddress = new URL(subscription.endpoint).hostname;
  return await withSpan(
    "notification.push.send",
    "notification.push.send",
    {},
    async (setSpanAttributes) => {
      let outcome: PushOutcome;
      let statusCode: number | undefined;
      try {
        ({ statusCode } = await webPush.sendNotification(subscription, body, {
          TTL: PUSH_TTL_SECONDS,
          contentEncoding: "aes128gcm",
          timeout: PUSH_TIMEOUT_MS,
          urgency: "normal",
          vapidDetails: config,
        }));
        outcome = "delivered";
      } catch (error) {
        statusCode =
          error instanceof WebPushError ? error.statusCode : undefined;
        outcome = statusCode === 404 || statusCode === 410 ? "gone" : "failed";
        if (outcome === "failed") {
          setSpanStatus("error");
          logWarn("notification.push.failed", {
            "error.type": pushErrorType(error),
            "server.address": serverAddress,
          });
        }
      }
      setSpanAttributes({ "app.notification.push.outcome": outcome });
      if (statusCode) {
        setSpanAttributes({ "http.response.status_code": statusCode });
      }
      return outcome;
    },
    { "server.address": serverAddress },
  );
}

export async function sendPushNotificationToUser(args: {
  config: WebPushConfig;
  db: JuniorDatabase;
  kind: PushNotificationKind;
  payload: PushNotificationPayload;
  userId: string;
}): Promise<PushNotificationResult> {
  const subscriptions = (
    await listPushTokens(args.db, args.userId, ["web"])
  ).filter((token): token is StoredWebPushToken => token.kind === "web");
  const close = await listClearedInboxItemPushes(
    args.db,
    args.userId,
    Date.now() - PUSH_TTL_SECONDS * 1000,
  );
  const body = JSON.stringify(
    close.length > 0 ? { ...args.payload, close } : args.payload,
  );
  const outcomes = await mapBounded(subscriptions, (subscription) =>
    sendToDevice(subscription, body, args.config),
  );
  const gone = subscriptions
    .filter((_, index) => outcomes[index] === "gone")
    .map((subscription) => subscription.id);
  await deletePushTokensById(args.db, gone);
  const result: PushNotificationResult = {
    delivered: outcomes.filter((outcome) => outcome === "delivered").length,
    devices: subscriptions.length,
    failed: outcomes.filter((outcome) => outcome === "failed").length,
    removed: gone.length,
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
