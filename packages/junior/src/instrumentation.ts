import * as Sentry from "@/chat/sentry";
import { configureLogging } from "@/chat/logging";
import { getCurrentThreadPrivacy } from "@/chat/thread-privacy";
import {
  setChatSpanEndAttributes,
  setChatSpanStartAttributes,
  shouldRecordChatContent,
} from "@/chat/pi/chat-span";
import { subscribeGatewayRequestTiming } from "@/chat/pi/gateway-request-timing";
import { REDIS_STATE_VALUE_KEY_PREFIX } from "@/chat/state/redis-keys";
import {
  scrubPrivateSentryEvent,
  scrubPrivateSentryLog,
  scrubPrivateSentrySpan,
} from "@/chat/sentry-payload-filter";
import {
  getDeploymentServiceVersion,
  getDeploymentTelemetryAttributes,
} from "@/deployment";

export {
  nameRequestRoute,
  routeNameMiddleware,
} from "@/chat/sentry-route-name";

const RATE_LIMIT_HEADERS = [
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-resource",
  "x-ratelimit-used",
];

const MANUAL_GEN_AI_INTEGRATIONS = new Set([
  "Anthropic_AI",
  "Google_GenAI",
  "Groq",
  "Mistral",
  "OpenAI",
  "PiAi",
  "TogetherAI",
  "VercelAI",
]);

function getSampleRate(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getBoolean(value: string | undefined, fallback: boolean): boolean {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function getEnvironment(env: NodeJS.ProcessEnv): string | undefined {
  return env["SENTRY_ENVIRONMENT"] ?? env["VERCEL_ENV"] ?? env["NODE_ENV"];
}

function getTracesSampleRate(env: NodeJS.ProcessEnv): number {
  return getSampleRate(env["SENTRY_TRACES_SAMPLE_RATE"], 1);
}

export interface BrowserSentryConfig {
  baggage?: string | undefined;
  dsn: string;
  environment?: string | undefined;
  release?: string | undefined;
  sentryTrace?: string | undefined;
  tracesSampleRate: number;
}

export function getBrowserSentryConfig(): BrowserSentryConfig | undefined {
  const dsn = process.env["SENTRY_DSN"]?.trim();
  if (!dsn) return undefined;
  const trace = Sentry.getTraceData();
  return {
    baggage: trace.baggage,
    dsn,
    environment: getEnvironment(process.env),
    release: getDeploymentServiceVersion(process.env),
    sentryTrace: trace["sentry-trace"],
    tracesSampleRate: getTracesSampleRate(process.env),
  };
}

function setAiSdkSpanAttributes(span: Sentry.Span): void {
  span.setAttribute(
    "app.conversation.privacy",
    getCurrentThreadPrivacy() ?? "private",
  );
}

export function createSentryOptions(
  env: NodeJS.ProcessEnv,
): Sentry.NodeOptions {
  const dsn = env["SENTRY_DSN"];
  const enableLogs = getBoolean(
    env["SENTRY_ENABLE_LOGS"],
    Boolean(dsn || env["SENTRY_SPOTLIGHT"]?.trim()),
  );

  return {
    dsn,
    environment: getEnvironment(env),
    release: getDeploymentServiceVersion(env),
    tracesSampleRate: getTracesSampleRate(env),
    ignoreSpans: [
      { op: "http.server", attributes: { "url.path": "/_vercel/ping" } },
      { op: "middleware" },
    ],
    dataCollection: {
      httpBodies: [],
      httpHeaders: {
        request: {
          allow: [
            "accept",
            "baggage",
            "content-encoding",
            "content-length",
            "content-type",
            "host",
            "sentry-trace",
            "user-agent",
            "x-github-delivery",
            "x-github-event",
            "x-slack-request-timestamp",
            "x-slack-retry",
            "x-vercel-id",
          ],
        },
      },
      urlQueryParams: false,
      databaseQueryData: false,
    },
    beforeSend: scrubPrivateSentryEvent,
    beforeSendLog: enableLogs ? scrubPrivateSentryLog : () => null,
    beforeSendSpan: scrubPrivateSentrySpan,
    integrations: (defaultIntegrations) => [
      ...defaultIntegrations.filter(
        (integration) =>
          !MANUAL_GEN_AI_INTEGRATIONS.has(integration.name) &&
          integration.name !== "Dedupe" &&
          integration.name !== "NodeFetch" &&
          integration.name !== "Redis",
      ),
      Sentry.redisIntegration({
        cachePrefixes: [REDIS_STATE_VALUE_KEY_PREFIX],
      }),
      Sentry.nativeNodeFetchIntegration({
        headersToSpanAttributes: { responseHeaders: RATE_LIMIT_HEADERS },
      }),
      Sentry.piAiIntegration({
        recordInputs: shouldRecordChatContent,
        recordOutputs: shouldRecordChatContent,
        onSpanStart: setChatSpanStartAttributes,
        onSpanEnd: setChatSpanEndAttributes,
      }),
      Sentry.vercelAIIntegration({
        recordInputs: shouldRecordChatContent,
        recordOutputs: shouldRecordChatContent,
        onSpanStart: setAiSdkSpanAttributes,
      }),
    ],
  };
}

export function initSentry(): void {
  if (Sentry.getClient()) {
    return;
  }

  Sentry.init(createSentryOptions(process.env));

  Sentry.getGlobalScope().setAttributes(
    getDeploymentTelemetryAttributes(process.env),
  );
  Sentry.getGlobalScope().addEventProcessor((event) =>
    event.type === "feedback" ? scrubPrivateSentryEvent(event) : event,
  );
  subscribeGatewayRequestTiming();
  configureLogging(process.env);
}
