import * as Sentry from "@/chat/sentry";
import { configureLogging } from "@/chat/logging";
import { getCurrentConversationPrivacy } from "@/chat/conversation-privacy";
import { getLogContextAttributesForSpan } from "@/chat/logging";
import {
  setChatSpanEndAttributes,
  setChatSpanStartAttributes,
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

// Pi drives these provider SDKs. The SDK skips their spans inside a pi-ai
// span, but core's model client records its own span around them.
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

/** Browser SDK settings and the current request's trace, for an HTML page. */
export interface BrowserSentryConfig {
  baggage?: string | undefined;
  dsn: string;
  environment?: string | undefined;
  release?: string | undefined;
  sentryTrace?: string | undefined;
  tracesSampleRate: number;
}

/**
 * Read the settings a served page needs to send browser spans to the same
 * project, continuing the trace of the request that rendered it.
 */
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

// The AI integrations record prompts and responses only for public
// Conversations. They decide when each call starts.
const recordAiContent = () => getCurrentConversationPrivacy() === "public";

// Runs for every AI SDK span, in the async context of the call. The spans are
// not Junior agent spans, so they get no `gen_ai.agent.name`.
function setAiSdkSpanAttributes(span: Sentry.Span): void {
  span.setAttributes({
    ...getLogContextAttributesForSpan("gen_ai.chat"),
    "app.conversation.privacy": getCurrentConversationPrivacy() ?? "private",
  });
}

/** Junior's Sentry SDK options for `env`. `initSentry()` passes them to `Sentry.init`. */
export function createSentryOptions(
  env: NodeJS.ProcessEnv,
): Sentry.NodeOptions {
  const dsn = env["SENTRY_DSN"];
  // `SENTRY_SPOTLIGHT` sends events to a local server, such as the Sentry
  // Local server that `pnpm dev` starts. Logs go there too.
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
      // Vercel health checks
      { op: "http.server", attributes: { "url.path": "/_vercel/ping" } },
    ],
    dataCollection: {
      // Request and response bodies carry model prompts, webhook payloads,
      // signed callbacks, and sandbox egress content. Collect none.
      httpBodies: [],
      // Other request headers carry credentials and full upstream paths:
      // `forwarded` holds a Vercel bearer, `vercel-forwarded-path` and
      // `referer` keep query strings, and webhooks send HMAC signatures. The
      // SDK matches these terms as substrings of the header name.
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
      // Query spans must not carry bound parameter values.
      databaseQueryData: false,
    },
    beforeSend: scrubPrivateSentryEvent,
    beforeSendLog: enableLogs ? scrubPrivateSentryLog : () => null,
    beforeSendSpan: scrubPrivateSentrySpan,
    integrations: (defaultIntegrations) => [
      ...defaultIntegrations.filter(
        (integration) =>
          !MANUAL_GEN_AI_INTEGRATIONS.has(integration.name) &&
          // Dedupe drops an error event that matches the previous one, after
          // `captureException` has returned its id. A failed Turn shows that
          // id to the person as its reference, so each capture must send its
          // event. Sentry still groups the events into one issue.
          integration.name !== "Dedupe" &&
          integration.name !== "NodeFetch" &&
          integration.name !== "Redis",
      ),
      // As cache spans, state value commands stay out of the db issue
      // detectors, which would open one issue per key.
      Sentry.redisIntegration({
        cachePrefixes: [REDIS_STATE_VALUE_KEY_PREFIX],
      }),
      // Providers report their remaining request budget in these headers.
      // On each outgoing fetch span they show which caller spent a shared
      // budget, such as the GitHub App installation's GraphQL points.
      Sentry.nativeNodeFetchIntegration({
        headersToSpanAttributes: { responseHeaders: RATE_LIMIT_HEADERS },
      }),
      Sentry.piAiIntegration({
        recordInputs: recordAiContent,
        recordOutputs: recordAiContent,
        onSpanStart: setChatSpanStartAttributes,
        onSpanEnd: setChatSpanEndAttributes,
      }),
      Sentry.vercelAIIntegration({
        recordInputs: recordAiContent,
        recordOutputs: recordAiContent,
        onSpanStart: setAiSdkSpanAttributes,
      }),
    ],
  };
}

/**
 * Set up Sentry and logging for the Junior runtime, once per process. Call it
 * at the top of your entry point, before `createApp()`.
 */
export function initSentry(): void {
  if (Sentry.getClient()) {
    return;
  }

  Sentry.init(createSentryOptions(process.env));

  // Keep deployment identity centralized so every emitted span, log, and metric carries it.
  Sentry.getGlobalScope().setAttributes(
    getDeploymentTelemetryAttributes(process.env),
  );
  // `beforeSend` sees only error events. User feedback from `submitFeedback`
  // carries the same request and breadcrumb data, so scrub it the same way.
  Sentry.getGlobalScope().addEventProcessor((event) =>
    event.type === "feedback" ? scrubPrivateSentryEvent(event) : event,
  );
  subscribeGatewayRequestTiming();
  configureLogging(process.env);
}
