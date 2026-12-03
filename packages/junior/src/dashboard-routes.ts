// Dashboard routes that createApp() mounts. Dashboard-enabled apps reject
// plugin route patterns that can shadow dashboard or auth paths.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { PluginRouteMethod, User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { SignInAuth } from "@/chat/sign-in/auth";
import type {
  PluginApiRouteRegistration,
  PluginRouteRegistration,
} from "@/chat/plugins/hooks/routes";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";

export interface JuniorDashboardOptions {
  /** Browser auth route prefix used by Better Auth. */
  authPath?: string;
  /** Require a dashboard browser session before serving dashboard pages and APIs. */
  authRequired?: boolean;
  /** Browser route prefix for the dashboard shell. */
  basePath?: string;
  /** Public deployment origin used for auth callbacks and external links. */
  baseURL?: string;
  /** Disable dashboard route mounting while preserving serializable config shape. */
  disabled?: boolean;
  /** Browser tab icon: an https URL or a path. Defaults to `iconUrl`. */
  faviconUrl?: string;
  /** Agent image: an https URL or a path. Defaults to the built-in avatar. */
  iconUrl?: string;
  /** Replace Conversation route responses with dashboard visual-QA fixtures. */
  mockConversations?: boolean;
  /** Browser session lifetime in seconds. */
  sessionMaxAgeSeconds?: number;
  /** Additional trusted origins accepted by Better Auth. */
  trustedOrigins?: string[];
}

export interface JuniorDashboardRuntimeOptions extends JuniorDashboardOptions {
  /** The configured bot name (`config.bot.userName`). */
  agentName: string;
  /** The app context that the dashboard's API routes read config from. */
  app: AppContext;
  /** The app's `allowedDomains`. Dashboard auth requires at least one. */
  allowedDomains: string[];
  /** Google sign-in session of the dashboard. */
  auth?: SignInAuth;
  authenticatedRoutes?: readonly AuthenticatedRoute[];
  conversationWorkQueue?: ConversationWorkQueue;
  pluginRoutes?: PluginApiRouteRegistration[];
}

interface DashboardApp {
  fetch(request: Request): Promise<Response> | Response;
}

export type CreateDashboardApp = (
  options: JuniorDashboardRuntimeOptions,
) => DashboardApp;

export interface HostRouteRegistration {
  handler(request: Request): Promise<Response> | Response;
  method?: PluginRouteMethod | readonly PluginRouteMethod[];
  path: string;
}

export interface AuthenticatedRoute {
  handler(request: Request, user: User): Promise<Response> | Response;
  method?: PluginRouteMethod | readonly PluginRouteMethod[];
  path: string;
}

const DASHBOARD_PACKAGE_NAME = "@sentry/junior-dashboard";

/**
 * Return true when the dashboard requires Google sign-in. Core passes this
 * value to the dashboard app, so features that need a signed-in user use the
 * same rule as the dashboard.
 */
export function dashboardRequiresSignIn(
  app: Pick<AppContext, "config">,
  dashboard: JuniorDashboardOptions | undefined,
): boolean {
  if (!dashboard || dashboard.disabled) return false;
  return dashboard.authRequired ?? app.config.signIn.dashboardAuthRequired;
}

/** Mount the dashboard app on the dashboard-owned host paths. */
export async function createDashboardRouteRegistrations(args: {
  allowedDomains: string[];
  app: AppContext;
  auth: SignInAuth | undefined;
  authenticatedRoutes: readonly AuthenticatedRoute[];
  conversationWorkQueue: ConversationWorkQueue;
  dashboard: JuniorDashboardOptions | undefined;
  createDashboardApp: CreateDashboardApp | undefined;
  pluginRoutes: PluginApiRouteRegistration[];
}): Promise<HostRouteRegistration[]> {
  if (!args.dashboard || args.dashboard.disabled) {
    return [];
  }

  const createDashboardApp =
    args.createDashboardApp ??
    (await loadDashboardAppFactory(args.app.paths.cwd));
  return dashboardRouteRegistrations({
    allowedDomains: args.allowedDomains,
    app: args.app,
    auth: args.auth,
    authenticatedRoutes: args.authenticatedRoutes,
    conversationWorkQueue: args.conversationWorkQueue,
    dashboard: args.dashboard,
    createDashboardApp,
    pluginRoutes: args.pluginRoutes,
  });
}

async function loadDashboardAppFactory(
  cwd: string,
): Promise<CreateDashboardApp> {
  try {
    const appRequire = createRequire(`${cwd}/package.json`);
    const mod: unknown = await import(
      pathToFileURL(appRequire.resolve(DASHBOARD_PACKAGE_NAME)).href
    );
    return dashboardAppFactoryFromModule(mod);
  } catch (error) {
    if (isMissingDashboardPackage(error)) {
      throw new Error(
        'createApp({ dashboard }) requires installing "@sentry/junior-dashboard"',
        { cause: error },
      );
    }
    throw error;
  }
}

function dashboardAppFactoryFromModule(mod: unknown): CreateDashboardApp {
  if (
    !mod ||
    typeof mod !== "object" ||
    typeof (mod as { createDashboardApp?: unknown }).createDashboardApp !==
      "function"
  ) {
    throw new Error(
      '@sentry/junior-dashboard must export a "createDashboardApp" function',
    );
  }
  return (mod as { createDashboardApp: CreateDashboardApp }).createDashboardApp;
}

function isMissingDashboardPackage(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: string }).code;
  return (
    (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
    error.message.includes("@sentry/junior-dashboard")
  );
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

/** List every route path core forwards to the dashboard app and reserves from plugin routes. */
function dashboardHostRoutePaths(
  dashboard: JuniorDashboardOptions,
  authenticatedRoutes: readonly AuthenticatedRoute[] = [],
): string[] {
  const basePath = normalizeDashboardPath(dashboard.basePath, "/");
  const authPath = normalizeDashboardPath(dashboard.authPath, "/api/auth");
  const pagePath = (suffix: string) =>
    basePath === "/" ? `/${suffix}` : `${basePath}/${suffix}`;
  const conversationsPath = pagePath("conversations");
  const peoplePath = pagePath("people");
  const pagePaths = [
    basePath,
    pagePath("admin"),
    pagePath("code"),
    `${pagePath("code")}/*`,
    conversationsPath,
    `${conversationsPath}/*`,
    pagePath("locations"),
    `${pagePath("locations")}/*`,
    pagePath("inbox"),
    pagePath("review"),
    peoplePath,
    `${peoplePath}/*`,
    pagePath("automations"),
    `${pagePath("automations")}/*`,
    pagePath("tasks"),
    `${pagePath("tasks")}/*`,
    pagePath("memories"),
    `${pagePath("memories")}/*`,
    pagePath("system"),
    `${pagePath("system")}/*`,
    pagePath("plugins"),
    `${pagePath("plugins")}/*`,
    pagePath("settings"),
    `${pagePath("settings")}/*`,
    `${pagePath("spaces")}/*`,
  ];
  const loginPath = basePath === "/" ? "/auth/login" : `${basePath}/auth/login`;

  return [
    ...pagePaths,
    "/favicon.ico",
    "/_junior/dashboard/avatar.png",
    "/_junior/dashboard/object-icons/*",
    "/_junior/dashboard/assets/*",
    "/_junior/dashboard/icon-512.png",
    "/_junior/dashboard/manifest.webmanifest",
    "/_junior/dashboard/sw.js",
    loginPath,
    "/api/health",
    "/api/runtime",
    "/api/memory",
    "/api/memory/*",
    "/api/plugins",
    "/api/plugins/*",
    "/api/plugin-reports",
    "/api/user-pages",
    "/api/user-pages/*",
    "/api/user-customization",
    "/api/user-customization/*",
    "/api/automations",
    "/api/automations/*",
    "/api/skills",
    "/api/skills/*",
    "/api/code",
    "/api/code/*",
    "/api/connections",
    "/api/connections/*",
    "/api/notifications",
    "/api/notifications/*",
    "/api/images/*",
    "/api/objects",
    "/api/stats",
    "/api/versions",
    "/api/conversations",
    "/api/conversations/*",
    "/api/locations",
    "/api/locations/*",
    "/api/people",
    "/api/people/*",
    "/api/inbox/*",
    "/api/inbox-items",
    "/api/inbox-items/*",
    "/api/search",
    "/api/spaces",
    "/api/spaces/*",
    "/api/personal-tokens",
    "/api/personal-tokens/*",
    "/api/service-accounts",
    "/api/service-accounts/*",
    "/api/cache-warming",
    "/api/cache-warming/*",
    "/api/gateway-providers",
    "/api/workspaces",
    "/api/workspaces/*",
    "/api/config",
    "/api/me",
    ...authenticatedRoutes.map((route) => route.path),
    authPath,
    `${authPath}/*`,
  ];
}

function routePrefixCoversPath(routePrefix: string, path: string): boolean {
  return (
    routePrefix === "/" ||
    path === routePrefix ||
    path.startsWith(`${routePrefix}/`)
  );
}

function routeSegments(path: string): string[] {
  return normalizeDashboardPath(path, "/").split("/").filter(Boolean);
}

function routeSegmentMatches(pattern: string, value: string): boolean {
  return pattern === value || pattern === "*" || pattern.startsWith(":");
}

function routePatternMatchesConcretePath(
  pattern: string,
  concretePath: string,
): boolean {
  const patternSegments = routeSegments(pattern);
  const pathSegments = routeSegments(concretePath);
  for (let index = 0; index < patternSegments.length; index += 1) {
    const segment = patternSegments[index] ?? "";
    if (segment === "**" || segment === "*") {
      return true;
    }
    const value = pathSegments[index];
    if (!value || !routeSegmentMatches(segment, value)) {
      return false;
    }
  }
  return patternSegments.length === pathSegments.length;
}

function routePatternExamples(routePath: string): string[] {
  const normalized = normalizeDashboardPath(routePath, "/");
  if (!normalized.endsWith("/*") && !normalized.endsWith("/**")) {
    return [normalized];
  }
  const prefix = normalizeDashboardPath(
    normalized.endsWith("/*")
      ? normalized.slice(0, -2)
      : normalized.slice(0, -3),
    "/",
  );
  return [
    prefix,
    prefix === "/" ? "/__dashboard__" : `${prefix}/__dashboard__`,
  ];
}

function routePatternOverlaps(ownedPath: string, routePath: string): boolean {
  if (
    ownedPath.endsWith("/*") &&
    routePrefixCoversPath(ownedPath.slice(0, -2), routePath)
  ) {
    return true;
  }
  return routePatternExamples(ownedPath).some((example) =>
    routePatternMatchesConcretePath(routePath, example),
  );
}

function dashboardOwnedRoutePath(
  routePath: string,
  dashboard: JuniorDashboardOptions,
  authenticatedRoutes: readonly AuthenticatedRoute[] = [],
): boolean {
  return dashboardHostRoutePaths(dashboard, authenticatedRoutes).some((path) =>
    routePatternOverlaps(path, routePath),
  );
}

function dashboardRouteRegistrations(args: {
  allowedDomains: string[];
  app: AppContext;
  auth: SignInAuth | undefined;
  authenticatedRoutes: readonly AuthenticatedRoute[];
  conversationWorkQueue: ConversationWorkQueue;
  dashboard: JuniorDashboardOptions;
  createDashboardApp: CreateDashboardApp;
  pluginRoutes: PluginApiRouteRegistration[];
}): HostRouteRegistration[] {
  let app: DashboardApp | undefined;
  const fetch = (request: Request) => {
    const dashboardOptions: JuniorDashboardRuntimeOptions = {
      ...args.dashboard,
      agentName: args.app.config.bot.userName,
      allowedDomains: args.allowedDomains,
      app: args.app,
      authRequired: dashboardRequiresSignIn(args.app, args.dashboard),
      ...(args.auth ? { auth: args.auth } : undefined),
      authenticatedRoutes: args.authenticatedRoutes,
      conversationWorkQueue: args.conversationWorkQueue,
      pluginRoutes: args.pluginRoutes,
    };
    app ??= args.createDashboardApp(dashboardOptions);
    if (!app || typeof app.fetch !== "function") {
      throw new Error("createDashboardApp() must return an app with fetch()");
    }
    return app.fetch(request);
  };

  return dashboardHostRoutePaths(args.dashboard, args.authenticatedRoutes).map(
    (path) => ({
      handler: fetch,
      path,
    }),
  );
}

/**
 * Reject plugin routes that would shadow dashboard or auth paths, or other
 * core routes that need the dashboard, such as the MCP routes.
 */
export function validateDashboardRouteOwnership(args: {
  authenticatedRoutes?: readonly AuthenticatedRoute[];
  /** Core host paths that mount before plugin routes. */
  coreRoutePaths?: readonly string[];
  dashboard: JuniorDashboardOptions | undefined;
  routes: PluginRouteRegistration[];
}): void {
  if (!args.dashboard || args.dashboard.disabled) {
    return;
  }
  for (const route of args.routes) {
    if (
      dashboardOwnedRoutePath(
        route.path,
        args.dashboard,
        args.authenticatedRoutes,
      ) ||
      (args.coreRoutePaths ?? []).some((path) =>
        routePatternOverlaps(path, route.path),
      )
    ) {
      throw new Error(
        `Plugin "${route.pluginName}" route "${route.path}" conflicts with core dashboard routes`,
      );
    }
  }
}
