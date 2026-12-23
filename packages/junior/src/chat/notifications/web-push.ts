import { mapBounded } from "@/fan-out";
import webPush, { WebPushError } from "web-push";
import { logWarn, setSpanStatus, withSpan } from "@/chat/logging";
import type { StoredWebPushToken } from "./store";
import type { AppContext } from "@/app/context-types";
import type { PushNotificationPayload, PushOutcome } from "./push";

export interface WebPushConfig {
  privateKey: string;
  publicKey: string;
  subject: string;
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

export async function sendWebPush(args: {
  config: WebPushConfig;
  devices: readonly StoredWebPushToken[];
  payload: PushNotificationPayload;
}): Promise<PushOutcome[]> {
  if (args.devices.length === 0) return [];
  const { question: _question, ...payload } = args.payload;
  const body = JSON.stringify(payload);
  return await mapBounded(args.devices, (device) =>
    sendToDevice(device, body, args.config),
  );
}
