import {
  objectIconPath,
  objectLinkFilterSchema,
  type ObjectIconName,
  type ObjectLinkFilter,
} from "@sentry/junior-plugin-api";
import type { ChatConfig } from "@/chat/config";
import type { BaseContext } from "@/base-context";

type DashboardLinkOptions = NonNullable<ChatConfig["dashboard"]>;

function dashboardLinkOptions(
  app: Pick<BaseContext, "config">,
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
  app: Pick<BaseContext, "config">,
  config: DashboardLinkOptions,
): string {
  const baseUrl = config.baseURL?.trim() || app.config.deployment.baseUrl;
  return baseUrl
    ? stripTrailingSlashes(withHttps(baseUrl))
    : "http://localhost:3000";
}

function resolveDashboardPath(
  app: Pick<BaseContext, "config">,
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

export function getDashboardThreadLink(
  app: Pick<BaseContext, "config">,
  threadId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/conversations/${encodeURIComponent(threadId)}`,
  );
}

export function getThreadAttachmentLink(
  app: Pick<BaseContext, "config">,
  threadId: string,
  attachmentId: string,
): string | undefined {
  const options = dashboardLinkOptions(app);
  return (
    options &&
    `${resolveDashboardBaseURL(app, options)}/api/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(attachmentId)}`
  );
}

export function isDashboardLink(
  app: Pick<BaseContext, "config">,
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

export function getDashboardSettingsLink(
  app: Pick<BaseContext, "config">,
): string | undefined {
  return resolveDashboardPath(app, "/settings");
}

function parseDashboardPageLink(
  app: Pick<BaseContext, "config">,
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
  const path = link.pathname.slice(base.pathname.length);
  const segment = path.endsWith("/") ? path.slice(0, -1) : path;
  if (!segment || segment.includes("/")) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

export function parseDashboardThreadLink(
  app: Pick<BaseContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/conversations/");
}

export function getDashboardSpaceLink(
  app: Pick<BaseContext, "config">,
  spaceId: string,
): string | undefined {
  return resolveDashboardPath(app, `/spaces/${encodeURIComponent(spaceId)}`);
}

export function getDashboardPersonLink(
  app: Pick<BaseContext, "config">,
  email: string,
): string | undefined {
  return resolveDashboardPath(app, `/people/${encodeURIComponent(email)}`);
}

export function parseDashboardPersonLink(
  app: Pick<BaseContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/people/");
}

export function getDashboardLinkFilter(
  app: Pick<BaseContext, "config">,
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

export function getDashboardTaskLink(
  app: Pick<BaseContext, "config">,
  taskId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/automations/${encodeURIComponent(taskId)}`,
  );
}

export function parseDashboardTaskLink(
  app: Pick<BaseContext, "config">,
  url: string,
): string | undefined {
  return parseDashboardPageLink(app, url, "/automations/");
}

export function getDashboardInboxItemLink(
  app: Pick<BaseContext, "config">,
  itemId: string,
): string | undefined {
  return resolveDashboardPath(app, `/inbox?item=${encodeURIComponent(itemId)}`);
}

export function getDashboardInboxItemSnoozeLink(
  app: Pick<BaseContext, "config">,
  itemId: string,
): string | undefined {
  return resolveDashboardPath(
    app,
    `/inbox?item=${encodeURIComponent(itemId)}&snooze=1`,
  );
}

export function getDashboardObjectIconLink(
  app: Pick<BaseContext, "config">,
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
