import type { ObjectLinkFilter } from "@sentry/junior-plugin-api";
import { sentryOrgPath } from "./urls.js";

const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;
const TRACE_PAGES = ["explore/traces/trace", "performance/trace"];
const TIMESTAMP_PATTERN = /^\d{9,11}(\.\d+)?$/;

export const SENTRY_TRACE_LINK_FILTERS: ObjectLinkFilter[] =
  TRACE_PAGES.flatMap((page) => [
    { host: "sentry.io", pathPattern: `/organizations/*/${page}/*` },
    { host: "*.sentry.io", pathPattern: `/${page}/*` },
  ]);

export interface SentryTraceLink {
  org: string;
  traceId: string;
  timestamp?: string;
}

export function parseSentryTraceLink(url: URL): SentryTraceLink | undefined {
  const orgPath = sentryOrgPath(url);
  if (!orgPath) return undefined;
  const traceId = orgPath.segments.at(-1) ?? "";
  const page = orgPath.segments.slice(0, -1).join("/");
  if (!TRACE_PAGES.includes(page) || !TRACE_ID_PATTERN.test(traceId)) {
    return undefined;
  }
  const timestamp = url.searchParams.get("timestamp") ?? "";
  return {
    org: orgPath.org,
    traceId: traceId.toLowerCase(),
    ...(TIMESTAMP_PATTERN.test(timestamp) && { timestamp }),
  };
}
