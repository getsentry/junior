import type { ObjectLinkFilter } from "@sentry/junior-plugin-api";

export const ORG_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const NUMERIC_ISSUE_ID_PATTERN = /^[1-9]\d{0,18}$/;
const SHORT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}-[0-9A-Za-z]{1,13}$/;
const SHORT_ID_SUFFIX_PATTERN = /^[0-9A-HJ-NP-TV-Z]+$/i;
const EVENT_ID_PATTERN = /^([0-9a-f]{32}|latest|recommended|oldest)$/i;
const FEEDBACK_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,99}:([1-9]\d{0,18})$/;

export const SENTRY_ISSUE_LINK_FILTERS: ObjectLinkFilter[] = [
  { host: "sentry.io", pathPattern: "/organizations/*/issues/*" },
  { host: "sentry.io", pathPattern: "/organizations/*/issues/*/events/*" },
  { host: "*.sentry.io", pathPattern: "/issues/*" },
  { host: "*.sentry.io", pathPattern: "/issues/*/events/*" },
  { host: "sentry.io", pathPattern: "/organizations/*/feedback" },
  { host: "*.sentry.io", path: "/feedback" },
];

export interface SentryIssueLink {
  issueId: string;
  org: string;
}

function isIssueId(value: string): boolean {
  if (NUMERIC_ISSUE_ID_PATTERN.test(value)) return true;
  if (!SHORT_ID_PATTERN.test(value)) return false;
  return SHORT_ID_SUFFIX_PATTERN.test(value.slice(value.lastIndexOf("-") + 1));
}

function customerDomainOrg(host: string): string | undefined {
  const labels = host.toLowerCase().split(".");
  return labels.length === 3 && labels[1] === "sentry" && labels[2] === "io"
    ? labels[0]
    : undefined;
}

export function sentryOrgPath(
  url: URL,
): { org: string; segments: string[] } | undefined {
  const segments = url.pathname.split("/").filter(Boolean);
  const host = url.host.toLowerCase();
  const [org, rest] =
    host === "sentry.io" && segments[0] === "organizations"
      ? [segments[1], segments.slice(2)]
      : [customerDomainOrg(host), segments];
  if (!org || !ORG_SLUG_PATTERN.test(org)) return undefined;
  return { org, segments: rest };
}

function feedbackIssueId(url: URL): string | undefined {
  const slug = url.searchParams.get("feedbackSlug")?.toLowerCase();
  return slug?.match(FEEDBACK_SLUG_PATTERN)?.[1];
}

export function parseSentryIssueLink(url: URL): SentryIssueLink | undefined {
  const orgPath = sentryOrgPath(url);
  if (!orgPath) return undefined;
  const { org, segments } = orgPath;
  const path = segments.join("/");
  if (path === "feedback" || path === "issues/feedback") {
    const issueId = feedbackIssueId(url);
    return issueId ? { issueId, org } : undefined;
  }
  const [issues, issueId, events, eventId, ...extra] = segments;
  if (issues !== "issues" || !issueId || !isIssueId(issueId)) return undefined;
  if (extra.length > 0) return undefined;
  if (events !== undefined) {
    if (events !== "events" || !eventId || !EVENT_ID_PATTERN.test(eventId)) {
      return undefined;
    }
  }
  return { issueId, org };
}
