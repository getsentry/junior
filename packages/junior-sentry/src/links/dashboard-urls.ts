import type { ObjectLinkFilter } from "@sentry/junior-plugin-api";
import { urlTimeRange, type TimeRange } from "./explore-urls.js";
import { sentryOrgPath } from "./urls.js";

const DASHBOARD_ID_PATTERN = /^[1-9]\d{0,14}$/;
const WIDGET_INDEX_PATTERN = /^(0|[1-9]\d{0,3})$/;
const PROJECT_PATTERN = /^(-1|[1-9]\d{0,18})$/;

export const SENTRY_DASHBOARD_LINK_FILTERS: ObjectLinkFilter[] = [
  { host: "sentry.io", pathPattern: "/organizations/*/dashboard/*" },
  { host: "sentry.io", pathPattern: "/organizations/*/dashboards/*" },
  { host: "*.sentry.io", pathPattern: "/dashboard/*" },
  { host: "*.sentry.io", pathPattern: "/dashboards/*" },
];

export const SENTRY_DASHBOARD_WIDGET_LINK_FILTERS: ObjectLinkFilter[] = [
  { host: "sentry.io", pathPattern: "/organizations/*/dashboard/*/widget/*" },
  { host: "*.sentry.io", pathPattern: "/dashboard/*/widget/*" },
];

export interface DashboardPageFilters {
  project: string[];
  environment: string[];
  release: string[];
  range?: TimeRange;
}

export interface SentryDashboardLink {
  org: string;
  dashboardId: number;
  widgetIndex?: number;
  filters: DashboardPageFilters;
}

function pageFilters(params: URLSearchParams): DashboardPageFilters {
  const filters: DashboardPageFilters = {
    project: params.getAll("project").filter((id) => PROJECT_PATTERN.test(id)),
    environment: params.getAll("environment").filter(Boolean),
    release: params.getAll("release").filter(Boolean),
  };
  const range = urlTimeRange(params);
  if (range) filters.range = range;
  return filters;
}

export function parseSentryDashboardLink(
  url: URL,
): SentryDashboardLink | undefined {
  const orgPath = sentryOrgPath(url);
  if (!orgPath) return undefined;
  const [page, id = "", widget, index = "", ...extra] = orgPath.segments;
  if (page !== "dashboard" && page !== "dashboards") return undefined;
  if (!DASHBOARD_ID_PATTERN.test(id) || extra.length > 0) return undefined;
  const link: SentryDashboardLink = {
    org: orgPath.org,
    dashboardId: Number(id),
    filters: pageFilters(url.searchParams),
  };
  if (widget === undefined) return link;
  if (
    page !== "dashboard" ||
    widget !== "widget" ||
    !WIDGET_INDEX_PATTERN.test(index)
  ) {
    return undefined;
  }
  link.widgetIndex = Number(index);
  return link;
}
