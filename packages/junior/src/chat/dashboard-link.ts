import {
  objectIconPath,
  objectLinkFilterSchema,
  type ObjectIconName,
  type ObjectLinkFilter,
} from "@sentry/junior-plugin-api";
import { type ChatConfig } from "@/chat/config";
import type { AppContext } from "@/app/context-types";

type DashboardLinkOptions = NonNullable<ChatConfig["dashboard"]>;

// The dashboard settings that createApp passed, or undefined when the
// dashboard is off and links are not built.
function dashboardLinkOptions(
  app: Pick<AppContext, "config">,
): DashboardLinkOptions | undefined {
  const options = app.config.dashboard;
  return options?.disabled ? undefined : options;
}

function withHttps(host: string): string {
  return host.startsWith("https://") || host.startsWith("http://")
    ? host
    : `https://${host}`;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 1 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function normalizeDashboardPath(
  path: string | undefined,
  fallback: string,
): string {
  const value = path?.trim() || fallback;
  const withSlash = value.startsWith("/") ? value : `/${value}`;
  return stripTrailingSlashes(withSlash);
}

function resolveDashboardBaseURL(
  app: Pick<AppContext, "config">,
  config: DashboardLinkOptions,
): string {
  const baseUrl = config.baseURL?.trim() || app.config.deployment.baseUrl;
  return baseUrl
    ? stripTrailingSlashes(withHttps(baseUrl))
    : "http://localhost:3000";
}

function resolveDashboardPath(
  app: Pick<AppContext, "config">,
  segmentPath: string,
): string | undefined {
  const options = dashboardLinkOptions(app);
  if (!options) {
    return undefined;
  }
  const baseURL = resolveDashboardBaseURL(app, options);
  const basePath = normalizeDashboardPath(options.basePath, "/");
  const path = basePath === "/" ? segmentPath : `${basePath}${segmentPath}`;
  return `${baseURL}${path}`;
}

/** Build the dashboard conversation URL when the core dashboard is enabled. */
export function getDashboardConversationLink(
  app: Pick<AppContext, "config">,
  conversationId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/conversations/${encodeURIComponent(conversationId)}`,
  );
}

/**
 * Return whether a URL is under the core dashboard base path. Other pages on
 * the same host are not Junior's.
 */
export function isDashboardLink(
  app: Pick<AppContext, "config">,
  url: URL,
): boolean {
  const root = resolveDashboardPath(app, "/");
  if (!root) return false;
  const base = new URL(root);
  const prefix = base.pathname.endsWith("/")
    ? base.pathname
    : `${base.pathname}/`;
  return (
    url.origin === base.origin &&
    (url.pathname.startsWith(prefix) || `${url.pathname}/` === prefix)
  );
}

/** Build the dashboard settings URL when the core dashboard is enabled. */
export function getDashboardSettingsLink(
  app: Pick<AppContext, "config">,
): string | undefined {
  return resolveDashboardPath(app, "/settings");
}

// Return the decoded segment after one dashboard page prefix, if the URL
// is that page.
function parseDashboardPageLink(
  app: Pick<AppContext, "config">,
  url: string,
  pagePrefix: string,
): string | undefined {
  const prefix = resolveDashboardPath(app, pagePrefix);
  if (!prefix || !URL.canParse(url)) return undefined;
  const base = new URL(prefix);
  const link = new URL(url);
  if (link.origin !== base.origin || !link.pathname.startsWith(base.pathname)) {
    return undefined;
  }
  // A trailing slash names the same page, as in link filters.
  const path = link.pathname.slice(base.pathname.length);
  const segment = path.endsWith("/") ? path.slice(0, -1) : path;
  if (!segment || segment.includes("/")) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** Return the Conversation id in a dashboard conversation URL, if it is one. */
export function parseDashboardConversationLink(
  app: Pick<AppContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/conversations/");
}

/** Build the dashboard URL of one Space's page. */
export function getDashboardSpaceLink(
  app: Pick<AppContext, "config">,
  spaceId: string,
): string | undefined {
  return resolveDashboardPath(app, `/spaces/${encodeURIComponent(spaceId)}`);
}

/** Build the dashboard URL of one person's page. */
export function getDashboardPersonLink(
  app: Pick<AppContext, "config">,
  email: string,
): string | undefined {
  return resolveDashboardPath(app, `/people/${encodeURIComponent(email)}`);
}

/** Return the email in a dashboard person URL, if it is one. */
export function parseDashboardPersonLink(
  app: Pick<AppContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/people/");
}

/**
 * Return the link filter for one dashboard page pattern, such as
 * `/conversations/*`, when the core dashboard is enabled.
 */
export function getDashboardLinkFilter(
  app: Pick<AppContext, "config">,
  pagePattern: string,
): ObjectLinkFilter | undefined {
  const link = resolveDashboardPath(app, pagePattern);
  if (!link) return undefined;
  const url = new URL(link);
  return objectLinkFilterSchema.parse({
    scheme: url.protocol.slice(0, -1),
    host: url.host,
    pathPattern: url.pathname,
  });
}

/** Build the dashboard task detail URL when the core dashboard is enabled. */
export function getDashboardTaskLink(
  app: Pick<AppContext, "config">,
  taskId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/automations/${encodeURIComponent(taskId)}`,
  );
}

/** Return the Automation id in a dashboard Automation URL, if it is one. */
export function parseDashboardTaskLink(
  app: Pick<AppContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/automations/");
}

/** Build the Inbox URL that selects one Inbox item. */
export function getDashboardInboxItemLink(
  app: Pick<AppContext, "config">,
  itemId: string,
): string | undefined {
  return resolveDashboardPath(app, `/inbox?item=${encodeURIComponent(itemId)}`);
}

/**
 * Build the dashboard URL that opens the snooze form of one Inbox item. A
 * chat card links it, since a message there looks the same to everyone.
 */
export function getDashboardInboxItemSnoozeLink(
  app: Pick<AppContext, "config">,
  itemId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/inbox?item=${encodeURIComponent(itemId)}&snooze=1`,
  );
}

/** Public icon asset URL. Headless and local installs keep text-only identity. */
export function getDashboardObjectIconLink(
  app: Pick<AppContext, "config">,
  icon: ObjectIconName,
): string | undefined {
  const options = dashboardLinkOptions(app);
  if (!options) return undefined;
  const url = new URL(
    objectIconPath(icon),
    resolveDashboardBaseURL(app, options),
  );
  if (url.protocol !== "https:" || url.hostname === "localhost")
    return undefined;
  return url.href;
}
