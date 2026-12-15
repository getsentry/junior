import type { ObjectLinkFilter } from "@sentry/junior-plugin-api";
import { sentryOrgPath } from "./urls.js";

const DETECTOR_ID_PATTERN = /^[1-9]\d{0,14}$/;
const MONITOR_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

const MONITOR_PAGES = [
  "monitors/*",
  "alerts/rules/uptime/*/*/details",
  "alerts/rules/crons/*/*/details",
];

export const SENTRY_MONITOR_LINK_FILTERS: ObjectLinkFilter[] =
  MONITOR_PAGES.flatMap((page) => [
    { host: "sentry.io", pathPattern: `/organizations/*/${page}` },
    { host: "*.sentry.io", pathPattern: `/${page}` },
  ]);

export type SentryMonitorLink =
  | { org: string; detectorId: number }
  | { org: string; cronSlug: string };

export function parseSentryMonitorLink(
  url: URL,
): SentryMonitorLink | undefined {
  const path = sentryOrgPath(url);
  if (!path) return undefined;
  const { org, segments } = path;
  if (segments[0] === "monitors" && segments.length === 2) {
    const id = segments[1] ?? "";
    return DETECTOR_ID_PATTERN.test(id)
      ? { org, detectorId: Number(id) }
      : undefined;
  }
  const [alerts, rules, kind, , id, details, ...extra] = segments;
  if (alerts !== "alerts" || rules !== "rules" || details !== "details") {
    return undefined;
  }
  if (extra.length > 0 || !id) return undefined;
  if (kind === "uptime" && DETECTOR_ID_PATTERN.test(id)) {
    return { org, detectorId: Number(id) };
  }
  if (kind === "crons" && MONITOR_SLUG_PATTERN.test(id)) {
    return { org, cronSlug: id };
  }
  return undefined;
}
