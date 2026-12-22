import { importPKCS8, SignJWT } from "jose";
import { Agent } from "undici";
import * as z from "zod";
import type { ChatConfig } from "@/chat/config";
import { logWarn, setSpanStatus, withSpan } from "@/chat/logging";
import type { ApnsEnvironment } from "./store";

export type ApnsOutcome = "delivered" | "failed" | "gone";

export interface ApnsRequest {
  body: string;
  collapseId?: string;
  deviceToken: string;
  environment: ApnsEnvironment;
  priority?: 5 | 10;
  pushType: "alert" | "liveactivity" | "widgets";
  topic: string;
}

export interface ApnsClient {
  topic: string;
  send(request: ApnsRequest): Promise<ApnsOutcome>;
  close(): Promise<void>;
}

const DEFAULT_APNS_TOPIC = "io.sentry.junior";

const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  development: "api.sandbox.push.apple.com",
  production: "api.push.apple.com",
};

const PROVIDER_TOKEN_WINDOW_MS = 30 * 60_000;
const CONNECTION_IDLE_MS = 10 * 60_000;
const PUSH_TTL_SECONDS = 12 * 60 * 60;
const PUSH_TIMEOUT_MS = 10_000;
const GONE_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

const apnsErrorSchema = z.object({ reason: z.string() });

async function signProviderToken(
  config: { keyId: string; privateKey: string; teamId: string },
  windowStartMs: number,
): Promise<string> {
  const key = await importPKCS8(config.privateKey, "ES256");
  return await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt(windowStartMs / 1000)
    .sign(key);
}

async function readReason(response: Response): Promise<string | undefined> {
  const parsed = apnsErrorSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  return parsed.success ? parsed.data.reason : undefined;
}

async function sendRequest(args: {
  dispatcher: Agent;
  providerToken: string;
  request: ApnsRequest;
}): Promise<ApnsOutcome> {
  const { request } = args;
  const serverAddress = APNS_HOSTS[request.environment];
  return await withSpan(
    "notification.push.send",
    "notification.push.send",
    {},
    async (setSpanAttributes) => {
      let outcome: ApnsOutcome;
      let statusCode: number | undefined;
      let reason: string | undefined;
      try {
        const init: RequestInit & { dispatcher: Agent } = {
          body: request.body,
          dispatcher: args.dispatcher,
          headers: {
            authorization: `bearer ${args.providerToken}`,
            ...(request.collapseId
              ? { "apns-collapse-id": request.collapseId }
              : undefined),
            "apns-expiration": String(
              Math.floor(Date.now() / 1000) + PUSH_TTL_SECONDS,
            ),
            "apns-priority": String(request.priority ?? 10),
            "apns-push-type": request.pushType,
            "apns-topic": request.topic,
          },
          method: "POST",
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        };
        const response = await fetch(
          `https://${serverAddress}/3/device/${request.deviceToken}`,
          init,
        );
        statusCode = response.status;
        if (response.ok) {
          outcome = "delivered";
        } else {
          reason = await readReason(response);
          outcome =
            statusCode === 410 || (reason && GONE_REASONS.has(reason))
              ? "gone"
              : "failed";
        }
      } catch (error) {
        outcome = "failed";
        reason = error instanceof Error ? error.name : "unknown";
      }
      if (outcome === "failed") {
        setSpanStatus("error");
        logWarn("notification.push.failed", {
          "error.type": reason ?? `http_${statusCode}`,
          "server.address": serverAddress,
        });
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

export function createApnsClient(
  config: ChatConfig["apns"],
): ApnsClient | undefined {
  const { keyId, privateKey, teamId } = config;
  if (!keyId || !privateKey || !teamId) return undefined;
  const dispatcher = new Agent({
    allowH2: true,
    keepAliveMaxTimeout: CONNECTION_IDLE_MS,
    keepAliveTimeout: CONNECTION_IDLE_MS,
  });
  let signed: { windowStartMs: number; token: Promise<string> } | undefined;
  const providerToken = () => {
    const windowStartMs =
      Math.floor(Date.now() / PROVIDER_TOKEN_WINDOW_MS) *
      PROVIDER_TOKEN_WINDOW_MS;
    if (signed?.windowStartMs !== windowStartMs) {
      signed = {
        windowStartMs,
        token: signProviderToken({ keyId, privateKey, teamId }, windowStartMs),
      };
    }
    return signed.token;
  };
  return {
    topic: config.topic || DEFAULT_APNS_TOPIC,
    send: async (request) =>
      await sendRequest({
        dispatcher,
        providerToken: await providerToken(),
        request,
      }),
    close: async () => {
      await dispatcher.close();
    },
  };
}
