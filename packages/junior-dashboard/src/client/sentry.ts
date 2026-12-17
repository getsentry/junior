import {
  BrowserClient,
  browserTracingCoreIntegration,
  captureFeedback,
  defaultStackParser,
  fetchTracingIntegration,
  getActiveSpan,
  getClient,
  getGlobalScope,
  getRootSpan,
  linkedTracesIntegration,
  longTasksIntegration,
  makeFetchTransport,
  setCurrentClient,
  spanToJSON,
  startInactiveSpan,
  updateSpanName,
  type BrowserOptions,
  type Span,
} from "@sentry/browser";
import type { BrowserSentryConfig } from "@sentry/junior/instrumentation";
import { isStandalone } from "./notifications/push";
import {
  DASHBOARD_BUILD_DRIFT_MESSAGE,
  dashboardServerBuild,
  dashboardBuildDrift,
} from "./dashboard-version";

declare global {
  interface Window {
    __JUNIOR_DASHBOARD_SENTRY__?: Omit<
      BrowserSentryConfig,
      "baggage" | "sentryTrace"
    >;
  }
}

type StreamedSpanJSON = Parameters<
  NonNullable<BrowserOptions["beforeSendSpan"]>
>[0];

const QUERY_ATTRIBUTE_KEYS = [
  "http.fragment",
  "http.query",
  "url.fragment",
  "url.query",
];
const ELEMENT_ATTRIBUTE_START = /\[(?:aria-label|type|name|title|alt|src)="/;

function scrubSelector(value: string): string {
  const start = value.search(ELEMENT_ATTRIBUTE_START);
  if (start === -1) return value;
  const end = value.lastIndexOf('"]');
  return end < start
    ? value.slice(0, start)
    : value.slice(0, start) + value.slice(end + 2);
}

function scrubAttribute(value: string): string {
  if (value.startsWith("https://") || value.startsWith("http://")) {
    return value.split(/[?#]/, 1)[0] ?? value;
  }
  return scrubSelector(value);
}

function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  for (const key of QUERY_ATTRIBUTE_KEYS) {
    delete span.attributes[key];
  }
  for (const [key, value] of Object.entries(span.attributes)) {
    if (typeof value === "string") {
      span.attributes[key] = scrubAttribute(value);
    }
  }
  return span;
}

function preFetchMs(): number | undefined {
  const [entry] = performance.getEntriesByType?.("navigation") ?? [];
  return entry
    ? Math.round((entry as PerformanceNavigationTiming).fetchStart)
    : undefined;
}

function activeRouteSpan(): Span | undefined {
  const activeSpan = getActiveSpan();
  if (!activeSpan) return undefined;
  const rootSpan = getRootSpan(activeSpan);
  const op = spanToJSON(rootSpan).attributes["sentry.op"];
  return op === "pageload" || op === "navigation" ? rootSpan : undefined;
}

export function nameRouteSpan(pattern: string): void {
  const span = activeRouteSpan();
  if (!span) return;
  updateSpanName(span, pattern);
  span.setAttribute("sentry.segment.name.source", "route");
}

export function recordContentShown(
  name: "Conversation transcript shown" | "Inbox list shown",
): void {
  const span = activeRouteSpan();
  if (!span) return;
  const { attributes, start_timestamp } = spanToJSON(span);
  startInactiveSpan({
    attributes: { "app.dashboard.load": attributes["sentry.op"] as string },
    name,
    op: "ui.render",
    parentSpan: span,
    startTime: start_timestamp,
  }).end();
}

export function recordCatchUpOffered(threadId: string): void {
  startInactiveSpan({
    attributes: { "gen_ai.conversation.id": threadId },
    name: "Catch-up offered",
    op: "ui.render",
    parentSpan: activeRouteSpan(),
  }).end();
}

export function recordPageLoadFailed(): void {
  startInactiveSpan({
    name: "Page failed to load",
    op: "ui.render",
    parentSpan: activeRouteSpan(),
  }).end();
}

function parseResponseValue<T>(
  response: Response,
  schema: { parse: (value: unknown) => T },
  value: unknown,
): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (!dashboardBuildDrift(dashboardServerBuild(response))) throw error;
    throw new Error(DASHBOARD_BUILD_DRIFT_MESSAGE, { cause: error });
  }
}

export async function readResponseJson<T>(
  response: Response,
  schema: { parse: (value: unknown) => T },
): Promise<T> {
  const routeSpan = activeRouteSpan();
  if (!routeSpan) {
    return parseResponseValue(response, schema, await response.json());
  }
  const span = startInactiveSpan({
    attributes: {
      "url.path": response.url ? new URL(response.url).pathname : undefined,
    },
    name: "Read API response",
    op: "deserialize",
    parentSpan: routeSpan,
  });
  try {
    const text = await response.text();
    const downloadedAt = performance.now();
    const json: unknown = JSON.parse(text);
    const parsedAt = performance.now();
    const value = parseResponseValue(response, schema, json);
    span.setAttributes({
      "app.dashboard.response.chars": text.length,
      "app.dashboard.response.json_parse_ms": Math.round(
        parsedAt - downloadedAt,
      ),
      "app.dashboard.response.schema_parse_ms": Math.round(
        performance.now() - parsedAt,
      ),
    });
    return value;
  } finally {
    span.end();
  }
}

export function recordMovedVersions(
  moved: readonly string[],
  feedMoved: readonly string[],
): void {
  if (moved.length === 0) return;
  startInactiveSpan({
    attributes: {
      "app.dashboard.versions.moved": moved.join(","),
      ...(feedMoved.length > 0
        ? { "app.dashboard.versions.feed_moved": feedMoved.join(",") }
        : undefined),
    },
    name: "Refresh changed reads",
    op: "function",
  }).end();
}

export type ReplyRating = "good" | "bad";

export type FeedbackTopic = "agent" | "new_ui";

type DashboardFeedback =
  | {
      threadId: string;
      kind: "reply_rating";
      messageId: string;
      rating: ReplyRating;
    }
  | { kind: "general"; topic: FeedbackTopic };

export function canSendFeedback(): boolean {
  return getClient() !== undefined;
}

export function sendFeedback(
  props: DashboardFeedback & {
    comment?: string;
    reader?: { email: string; name?: string | null };
  },
): void {
  const { comment, reader } = props;
  const fields =
    props.kind === "general"
      ? {
          label: undefined,
          source: "dashboard_feedback",
          tags: { "app.feedback.topic": props.topic },
        }
      : {
          label: props.rating === "good" ? "Good reply" : "Bad reply",
          source: "dashboard_reply_rating",
          tags: {
            "app.reply.rating": props.rating,
            "gen_ai.conversation.id": props.threadId,
            "messaging.message.id": props.messageId,
          },
        };
  captureFeedback({
    email: reader?.email,
    message: [fields.label, comment].filter(Boolean).join(": "),
    name: reader?.name || undefined,
    source: fields.source,
    tags: fields.tags,
    url: `${window.location.origin}${window.location.pathname}`,
  });
}

function trackResponseBodySize(): {
  onSpanEnd: (span: Span) => void;
  onRequestSpanStart: (span: Span) => void;
} {
  const pending = new Map<string, Span[]>();
  const remove = (url: string, span: Span) => {
    const spans = pending.get(url)?.filter((item) => item !== span);
    if (spans?.length) pending.set(url, spans);
    else pending.delete(url);
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!(entry instanceof PerformanceResourceTiming)) continue;
        if (entry.initiatorType !== "fetch") continue;
        const fetchStart = (performance.timeOrigin + entry.startTime) / 1000;
        let span: Span | undefined;
        let spanStart = 0;
        for (const item of pending.get(entry.name) ?? []) {
          const start = spanToJSON(item).start_timestamp;
          if (start <= fetchStart && start >= spanStart) {
            span = item;
            spanStart = start;
          }
        }
        if (!span) continue;
        remove(entry.name, span);
        span.setAttribute("http.response.body.size", entry.encodedBodySize);
      }
    }).observe({ type: "resource" });
  } catch {
    return { onRequestSpanStart: () => {}, onSpanEnd: () => {} };
  }
  return {
    onRequestSpanStart: (span) => {
      const url = spanToJSON(span).attributes["url.full"];
      if (typeof url !== "string") return;
      pending.set(url, [...(pending.get(url) ?? []), span]);
    },
    onSpanEnd: (span) => {
      const url = spanToJSON(span).attributes["url.full"];
      if (typeof url === "string") remove(url, span);
    },
  };
}

function markAbortedRequests(client: BrowserClient): void {
  const abortedAt = new WeakMap<Span, number>();
  client.on("beforeOutgoingRequestSpan", (span, hint) => {
    if (!("input" in hint) || !Array.isArray(hint.input)) return;
    const args: readonly unknown[] = hint.input;
    const [input, init] = args;
    const signal =
      typeof init === "object" &&
      init !== null &&
      "signal" in init &&
      init.signal instanceof AbortSignal
        ? init.signal
        : input instanceof Request
          ? input.signal
          : undefined;
    if (!signal) return;
    const record = () =>
      abortedAt.set(span, (performance.timeOrigin + performance.now()) / 1000);
    if (signal.aborted) record();
    else signal.addEventListener("abort", record, { once: true });
  });
  client.on("spanEnd", (span) => {
    const at = abortedAt.get(span);
    if (at === undefined) return;
    const { attributes, end_timestamp, status } = spanToJSON(span);
    if (
      status !== "error" ||
      "http.response.status_code" in attributes ||
      end_timestamp === undefined ||
      at > end_timestamp
    ) {
      return;
    }
    span.setStatus({ code: 2, message: "cancelled" });
  });
}

export function initDashboardSentry(): void {
  const config = window.__JUNIOR_DASHBOARD_SENTRY__;
  if (!config) return;
  const bodySize = trackResponseBodySize();
  const client = new BrowserClient({
    ...config,
    beforeSendSpan: scrubSpan,
    stackParser: defaultStackParser,
    transport: makeFetchTransport,
    integrations: [
      browserTracingCoreIntegration({
        beforeStartSpan: (options) =>
          options.op === "pageload"
            ? {
                ...options,
                attributes: {
                  ...options.attributes,
                  "app.dashboard.navigation.pre_fetch_ms": preFetchMs(),
                },
              }
            : options,
      }),
      fetchTracingIntegration({
        onRequestSpanStart: bodySize.onRequestSpanStart,
      }),
      linkedTracesIntegration(),
      longTasksIntegration(),
    ],
  });
  client.on("spanEnd", bodySize.onSpanEnd);
  markAbortedRequests(client);
  getGlobalScope().setAttribute(
    "app.dashboard.display_mode",
    isStandalone() ? "standalone" : "browser",
  );
  setCurrentClient(client);
  client.init();
}
