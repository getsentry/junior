import type { ObjectLinkFilter } from "@sentry/junior-plugin-api";
import { sentryOrgPath } from "./urls.js";

const WORKFLOW_ID_PATTERN = /^[1-9]\d{0,14}$/;

export const SENTRY_ALERT_LINK_FILTERS: ObjectLinkFilter[] = [
  { host: "sentry.io", pathPattern: "/organizations/*/monitors/alerts/*" },
  { host: "*.sentry.io", pathPattern: "/monitors/alerts/*" },
];

export interface SentryAlertLink {
  org: string;
  workflowId: number;
}

export function parseSentryAlertLink(url: URL): SentryAlertLink | undefined {
  const path = sentryOrgPath(url);
  if (!path) return undefined;
  const [monitors, alerts, id, ...extra] = path.segments;
  if (monitors !== "monitors" || alerts !== "alerts" || extra.length > 0) {
    return undefined;
  }
  return id && WORKFLOW_ID_PATTERN.test(id)
    ? { org: path.org, workflowId: Number(id) }
    : undefined;
}
