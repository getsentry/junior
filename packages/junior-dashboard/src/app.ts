import { objectIconImages } from "./object-icon-images";
import { Hono, type Context, type Next } from "hono";
import { routePath } from "hono/route";
import {
  authenticateApiBearerToken,
  authenticatePersonalToken,
  createJuniorApi,
  jsonResponse,
  REVALIDATED_READ_PATHS,
  revalidateContent,
  readViewerAvatarUrl,
  DEFAULT_USER_SETTINGS,
  readUserSettings,
  resolveViewerUser,
  updateUserSettings,
  updateViewerDisplayName,
  type UserSettings,
  type AppContext,
  type ThreadWorkQueue,
  type JuniorApiVariables,
} from "@sentry/junior/api";
import {
  apiErrorSchema,
  THREAD_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
} from "@sentry/junior/api/schema";
import {
  getBrowserSentryConfig,
  nameRequestRoute,
  routeNameMiddleware,
} from "@sentry/junior/instrumentation";
import { JUNIOR_VERSION } from "@sentry/junior/version";
import {
  DASHBOARD_BUILD_HEADER,
  DASHBOARD_VERSION_HEADER,
} from "./dashboard-version";
import { revalidateThread } from "./thread-cache";
import { threadOpenReadPath, type ThreadOpenDetail } from "./thread-open";
import type {
  PluginApiRouteRequestContext,
  PluginRouteApp,
} from "@sentry/junior-plugin-api";
import { pluginApiRouteRequestContextSchema } from "@sentry/junior-plugin-api";
import {
  dashboardBootstrapSchema,
  dashboardConfigSchema,
  dashboardIdentitySchema,
  dashboardProfileUpdateSchema,
  type DashboardBootstrap,
  type DashboardConfig,
  type DashboardIdentity,
} from "./api/schema";
import {
  dashboardBearerSession,
  dashboardBearerToken,
  dashboardSessionIsAuthorized,
  sanitizeDashboardSession,
  verifiedDashboardSessionEmail,
  type DashboardAuth,
  type DashboardSession,
} from "./auth";
import { isAuthPath, type AuthenticatedRoute } from "./authenticated-routes";
import { resetMockThreadViewerState } from "./mock-reporting/fixtures";
import { resetMockReadPositions } from "./mock-reporting/read-positions";
import { resetMockTodos } from "./mock-reporting/todos";
import { resetMockSpaces } from "./mock-reporting/spaces";
import { readMockCodeRepository } from "./mock-reporting/code-repository";
import {
  readMockThreadDetailReport,
  readMockThreadFeedPage,
} from "./mock-reporting/thread-reports";
import { readMockPeopleCode } from "./mock-reporting/fixtures";
import { readMockObjectLinks } from "./mock-reporting/objects";
import { readMockThreadOutline } from "./mock-reporting/outline";
import { readMockSearchRows } from "./mock-reporting/search-routes";
import { readMockInboxItemCount } from "./mock-reporting/inbox-item-routes";
import { resetMockInboxItems } from "./mock-reporting/inbox-items";
import { resetMockSends } from "./mock-reporting/sends";
import { readMockSpaceList } from "./mock-reporting/spaces";
import {
  createMockReportingApi,
  readMockNotificationSettings,
} from "./mock-reporting/routes";
import {
  DASHBOARD_AVATAR_HEADER_PATH,
  DASHBOARD_INSTALL_ICON_PATH,
  DASHBOARD_MANIFEST_PATH,
  dashboardPagePaths,
  readDashboardAvatarHeader,
  renderDashboard,
  renderFavicon,
  renderForbiddenPage,
  renderInstallIcon,
  renderManifest,
} from "./shell";
import {
  DASHBOARD_ASSETS_PATH,
  dashboardClientBuild,
  dashboardPublicAssetResponse,
} from "./public-assets";
import {
  DASHBOARD_SERVICE_WORKER_PATH,
  renderServiceWorker,
} from "./service-worker";
import { normalizeDashboardPath, resolveDashboardBaseURL } from "./url";

const DEFAULT_BASE_PATH = "/";
const DEFAULT_AUTH_PATH = "/api/auth";
const LOGIN_NEXT_PARAM = "next";
const LOCAL_VIEWER_EMAIL = "dev@example.com";
// After this, the page reads the detail itself. A slow read would be as slow
// again from the client, so this only ends a read that hangs.
const THREAD_OPEN_DETAIL_TIMEOUT_MS = 10_000;
// The headers of a detail response that the client reads.
const THREAD_OPEN_DETAIL_HEADERS = [
  THREAD_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
  DASHBOARD_BUILD_HEADER,
];
/** Process-local profile settings for mock reporting only. */
const mockDisplayNamesByEmail = new Map<string, string>();
const mockUserSettingsByEmail = new Map<string, UserSettings>();

/**
 * Clear process-local mock reporting state so tests sharing a worker do not
 * leak state. Call this from the built dashboard (`dist/app.js`), not
 * `src/app.ts` directly: tsup inlines `./mock-reporting/fixtures` into this
 * bundle, so an unbundled import elsewhere would reset a different copy of
 * the module state than the one the running server reads.
 */
export function resetMockDashboardState(): void {
  mockDisplayNamesByEmail.clear();
  resetMockThreadViewerState();
  mockUserSettingsByEmail.clear();
  resetMockReadPositions();
  resetMockTodos();
  resetMockInboxItems();
  resetMockSends();
  resetMockSpaces();
}

/**
 * Mock report readers for dashboard E2E specs. A spec that changes a mock
 * answer builds all of it with these, so it reads the state that the running
 * server reads. Read them from the built dashboard, as with
 * `resetMockDashboardState`.
 */
export const mockReports = {
  codeRepository: readMockCodeRepository,
  conversationDetail: readMockThreadDetailReport,
  conversationFeedPage: readMockThreadFeedPage,
  conversationOutline: readMockThreadOutline,
  inboxItemCount: readMockInboxItemCount,
  notificationSettings: readMockNotificationSettings,
  objectLinks: readMockObjectLinks,
  peopleCode: readMockPeopleCode,
  searchRows: readMockSearchRows,
  spaceList: readMockSpaceList,
};

export interface JuniorDashboardOptions {
  /** The configured bot name. Core passes `config.bot.name`. */
  agentName: string;
  basePath?: string;
  baseURL?: string;
  authPath?: string;
  authRequired?: boolean;
  auth?: DashboardAuth;
  mockConversations?: boolean | undefined;
}

interface DashboardRuntimeOptions extends JuniorDashboardOptions {
  /** The app context that core's API routes read config from. */
  app: AppContext;
  /** The app's `allowedDomains`, from core. Auth requires at least one. */
  allowedDomains?: string[];
  authenticatedRoutes?: readonly AuthenticatedRoute[];
  /** The queue `createApp()` uses, so web input reaches the same worker. */
  conversationWorkQueue?: ThreadWorkQueue;
  pluginRoutes?: DashboardPluginRoute[];
}

interface DashboardPluginRoute {
  app: PluginRouteApp;
  pluginName: string;
  prefix: string;
}

type Variables = JuniorApiVariables & { authSession: DashboardSession };

function hasSentryThreadLinks(): boolean {
  return Boolean(
    process.env["SENTRY_DSN"]?.trim() && process.env["SENTRY_ORG_SLUG"]?.trim(),
  );
}

function normalizeValues(values: string[] | undefined): string[] {
  return [
    ...new Set(
      (values ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean),
    ),
  ];
}

/** Read dashboard boolean env vars; only explicit true/false values apply. */
function readEnvFlag(name: string): boolean | undefined {
  const value = process.env[name]?.trim();
  if (!value) {
    return undefined;
  }
  return value === "true" ? true : value === "false" ? false : undefined;
}

function resolveDashboardOptions(
  options: DashboardRuntimeOptions,
): DashboardRuntimeOptions {
  return {
    ...options,
    mockConversations:
      options.mockConversations ??
      readEnvFlag("JUNIOR_DASHBOARD_MOCK_CONVERSATIONS"),
  };
}

function isJsonRoute(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

/** Plugin routes can serve pages, such as a link that Junior posts in Slack. */
function isPluginRoute(pathname: string): boolean {
  return pathname.startsWith("/api/plugins/");
}

/** A browser that opens a plugin route as a page, not a fetch. */
function isPluginPageRequest(request: Request): boolean {
  return (
    request.method === "GET" &&
    request.headers.get("sec-fetch-mode") === "navigate" &&
    isPluginRoute(new URL(request.url).pathname)
  );
}

function isDashboardPagePath(pathname: string, basePath: string): boolean {
  for (const { nested, path } of dashboardPagePaths(basePath)) {
    if (pathname === path || (nested && pathname.startsWith(`${path}/`))) {
      return true;
    }
  }

  return false;
}

interface DashboardReturnPathOptions {
  authenticatedRoutes?: readonly AuthenticatedRoute[];
}

function dashboardReturnPath(
  url: URL,
  basePath: string,
  options: DashboardReturnPathOptions = {},
): string | undefined {
  if (
    !isDashboardPagePath(url.pathname, basePath) &&
    !isAuthPath(url.pathname, options.authenticatedRoutes ?? []) &&
    !isPluginRoute(url.pathname)
  ) {
    return undefined;
  }

  const path = `${url.pathname}${url.search}`;
  return path === basePath ? undefined : path;
}

function requestedReturnPath(
  url: URL,
  basePath: string,
  options: DashboardReturnPathOptions = {},
): string | undefined {
  const next = url.searchParams.get(LOGIN_NEXT_PARAM);
  if (!next?.startsWith("/") || next.startsWith("//")) {
    return undefined;
  }

  const returnUrl = new URL(next, url.origin);
  if (
    returnUrl.origin !== url.origin ||
    (!isDashboardPagePath(returnUrl.pathname, basePath) &&
      !isAuthPath(returnUrl.pathname, options.authenticatedRoutes ?? []) &&
      !isPluginRoute(returnUrl.pathname))
  ) {
    return undefined;
  }

  return `${returnUrl.pathname}${returnUrl.search}`;
}

function dashboardLoginUrl(
  request: Request,
  basePath: string,
  canonicalBaseURL?: string,
  options: DashboardReturnPathOptions = {},
): string {
  const requestUrl = new URL(request.url);
  const url = canonicalBaseURL
    ? new URL(canonicalBaseURL)
    : new URL(request.url);
  url.pathname = dashboardLoginPath(basePath);
  url.search = "";
  const returnPath = dashboardReturnPath(requestUrl, basePath, options);
  if (returnPath) {
    url.searchParams.set(LOGIN_NEXT_PARAM, returnPath);
  }
  return url.toString();
}

function canonicalRequestUrl(
  request: Request,
  canonicalBaseURL: string | undefined,
): string | undefined {
  if (!canonicalBaseURL) {
    return undefined;
  }

  const requestUrl = new URL(request.url);
  const canonicalUrl = new URL(canonicalBaseURL);
  if (requestUrl.origin === canonicalUrl.origin) {
    return undefined;
  }

  canonicalUrl.pathname = requestUrl.pathname;
  canonicalUrl.search = requestUrl.search;
  return canonicalUrl.toString();
}

function dashboardLoginPath(basePath: string): string {
  return basePath === "/" ? "/auth/login" : `${basePath}/auth/login`;
}

function callbackUrl(
  request: Request,
  basePath: string,
  options: DashboardReturnPathOptions = {},
): string {
  const requestUrl = new URL(request.url);
  const returnPath = requestedReturnPath(requestUrl, basePath, options);
  const url = new URL(request.url);
  if (returnPath) {
    const returnUrl = new URL(returnPath, requestUrl.origin);
    url.pathname = returnUrl.pathname;
    url.search = returnUrl.search;
  } else {
    url.pathname = basePath;
    url.search = "";
  }
  return url.toString();
}

/**
 * Restart sign-in with the same return path when the Google callback fails,
 * for example on a stale OAuth state cookie. Without it, Better Auth sends
 * the person to `/` and the page is lost.
 */
function signInRetryUrl(
  request: Request,
  basePath: string,
  options: DashboardReturnPathOptions = {},
): string {
  const url = new URL(request.url);
  const returnPath = requestedReturnPath(url, basePath, options);
  url.search = "";
  if (returnPath) {
    url.searchParams.set(LOGIN_NEXT_PARAM, returnPath);
  }
  return url.toString();
}

function unauthorized(
  request: Request,
  basePath: string,
  canonicalBaseURL?: string,
  options: DashboardReturnPathOptions = {},
): Response {
  if (
    isJsonRoute(new URL(request.url).pathname) &&
    !isPluginPageRequest(request)
  ) {
    return jsonResponse(
      apiErrorSchema,
      { error: "unauthenticated" },
      { status: 401 },
    );
  }
  return Response.redirect(
    dashboardLoginUrl(request, basePath, canonicalBaseURL, options),
    302,
  );
}

function forbidden(request: Request, agentName: string): Response {
  if (!isJsonRoute(new URL(request.url).pathname)) {
    return renderForbiddenPage(agentName);
  }
  return jsonResponse(apiErrorSchema, { error: "forbidden" }, { status: 403 });
}

function localAuthBypassSession(email = LOCAL_VIEWER_EMAIL): DashboardSession {
  return {
    user: {
      email,
      emailVerified: true,
    },
  };
}

/** Build a local mock viewer without creating a durable Junior user. */
function mockViewerFromSession(session: DashboardSession) {
  const email = verifiedDashboardSessionEmail(session);
  if (!email) return undefined;
  const displayName =
    mockDisplayNamesByEmail.get(email) ??
    session.user.name?.trim() ??
    undefined;
  return {
    email,
    id: `mock-user:${email}`,
    identities: [],
    ...(displayName ? { displayName } : undefined),
  };
}

/** Strip the core-owned plugin prefix before dispatching to a plugin app. */
function pluginRouteRequest(request: Request, prefix: string): Request {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const nextPath =
    pathname === prefix ? "/" : pathname.slice(prefix.length) || "/";
  url.pathname = nextPath.startsWith("/") ? nextPath : `/${nextPath}`;
  return new Request(url, request);
}

/** Build the sanitized per-request context passed into plugin API route apps. */
function pluginRouteContext(
  pluginName: string,
  session: DashboardSession,
  viewer: Variables["viewer"],
): PluginApiRouteRequestContext {
  const { email, emailVerified, name } = session.user;
  return {
    auth: {
      user: {
        email,
        emailVerified,
        isAdmin: viewer?.isAdmin === true,
        name,
      },
    },
    pluginName,
  } satisfies PluginApiRouteRequestContext;
}

/** Create the authenticated dashboard Hono app mounted by Nitro. */
export function createDashboardApp(
  rawOptions: DashboardRuntimeOptions,
): Hono<{ Variables: Variables }> {
  const options = resolveDashboardOptions(rawOptions);

  const basePath = normalizeDashboardPath(
    options.basePath ?? DEFAULT_BASE_PATH,
    DEFAULT_BASE_PATH,
  );
  const authPath = normalizeDashboardPath(
    options.authPath ?? DEFAULT_AUTH_PATH,
    DEFAULT_AUTH_PATH,
  );
  const allowedDomains = normalizeValues(options.allowedDomains);
  const agentName = options.agentName;

  const authRequired = options.authRequired !== false;
  const configuredBaseURL = options.baseURL ?? process.env["JUNIOR_BASE_URL"];
  let canonicalBaseURL: string | undefined;
  if (authRequired && (configuredBaseURL || !options.auth)) {
    canonicalBaseURL = resolveDashboardBaseURL({ baseURL: configuredBaseURL });
  }

  if (authRequired && allowedDomains.length === 0) {
    throw new Error("Dashboard auth requires allowedDomains");
  }

  // Core owns the Google sign-in session.
  const auth = options.auth;
  if (authRequired && !auth) {
    throw new Error("Dashboard auth requires the core sign-in session");
  }
  const app = new Hono<{ Variables: Variables }>();
  const authenticatedRoutes = options.authenticatedRoutes ?? [];
  app.use("*", routeNameMiddleware());
  app.use("*", async function dashboardVersionHeader(c, next) {
    await next();
    // Tabs that loaded a client from before the build header still compare
    // this version.
    c.header(DASHBOARD_VERSION_HEADER, JUNIOR_VERSION);
    const build = dashboardClientBuild();
    if (build) c.header(DASHBOARD_BUILD_HEADER, build);
  });

  app.get(dashboardLoginPath(basePath), async (c) => {
    const canonicalUrl = canonicalRequestUrl(c.req.raw, canonicalBaseURL);
    if (canonicalUrl) return Response.redirect(canonicalUrl, 302);
    const returnUrl = callbackUrl(c.req.raw, basePath, {
      authenticatedRoutes,
    });
    if (!authRequired || !auth) {
      return Response.redirect(returnUrl, 302);
    }
    const session = await auth.getSession(c.req.raw);
    if (session && dashboardSessionIsAuthorized(session, allowedDomains)) {
      return Response.redirect(returnUrl, 302);
    }
    return auth.signInWithGoogle(
      c.req.raw,
      returnUrl,
      signInRetryUrl(c.req.raw, basePath, { authenticatedRoutes }),
    );
  });

  if (auth) {
    app.on(["GET", "POST"], `${authPath}/*`, (c) => auth.handler(c.req.raw));
  }

  // These fixed, non-sensitive images must be public so Slack can fetch them.
  app.get("/_junior/dashboard/object-icons/v1/:file", (c) => {
    const file = c.req.param("file");
    if (!file?.endsWith(".png")) return c.notFound();
    const icon = file.slice(0, -4);
    const image =
      icon && Object.hasOwn(objectIconImages, icon)
        ? objectIconImages[icon]
        : undefined;
    if (!image) return c.notFound();
    return new Response(Buffer.from(image, "base64"), {
      headers: {
        "content-type": "image/png",
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  });
  // Content-hashed browser files are public: the same files ship in the npm
  // package, and Nitro serves them as static assets without auth.
  app.get(`${DASHBOARD_ASSETS_PATH}/*`, (c) =>
    dashboardPublicAssetResponse(
      c.req.path.slice(DASHBOARD_ASSETS_PATH.length + 1),
    ),
  );
  app.get("/favicon.ico", () => renderFavicon());
  app.get(DASHBOARD_MANIFEST_PATH, () => renderManifest(basePath, agentName));
  app.get(DASHBOARD_INSTALL_ICON_PATH, () => renderInstallIcon());
  app.get(DASHBOARD_SERVICE_WORKER_PATH, () =>
    renderServiceWorker(basePath, agentName),
  );

  /** Resolve the Junior user for a verified dashboard session. */
  const resolveSessionViewer = async (session: DashboardSession) => {
    const email = verifiedDashboardSessionEmail(session);
    if (!email) {
      throw new Error("Authenticated dashboard session has no verified email");
    }
    // Mock reporting stays local and does not require durable user rows.
    const viewer = options.mockConversations
      ? mockViewerFromSession(session)
      : await resolveViewerUser(options.app, email);
    if (!viewer) {
      throw new Error("Authenticated dashboard user could not be resolved");
    }
    return viewer;
  };

  /**
   * Require dashboard auth for every later route; login, Better Auth callbacks,
   * favicon, install manifest, install icon, and the static service worker are
   * the only registration-order bypasses.
   */
  const requireAuth = async (
    c: Context<{ Variables: Variables }>,
    next: Next,
  ) => {
    const pathname = new URL(c.req.url).pathname;
    const appRoute = isAuthPath(pathname, authenticatedRoutes);
    if (appRoute) {
      const canonicalUrl = canonicalRequestUrl(c.req.raw, canonicalBaseURL);
      if (canonicalUrl) return Response.redirect(canonicalUrl, 302);
    }
    if (!authRequired) {
      const session = localAuthBypassSession();
      c.set("authSession", session);
      if (pathname.startsWith("/api/") || appRoute) {
        c.set("viewer", await resolveSessionViewer(session));
      }
      await next();
      return;
    }

    if (!auth) {
      return unauthorized(c.req.raw, basePath, canonicalBaseURL, {
        authenticatedRoutes,
      });
    }
    const browserSession = await auth.getSession(c.req.raw);
    const token = dashboardBearerToken(c.req.raw);
    const bearerApi =
      !appRoute &&
      !browserSession &&
      token &&
      pathname.startsWith("/api/") &&
      !pathname.startsWith("/api/personal-tokens")
        ? token
        : undefined;
    // An OAuth token for the REST API, such as the iOS app's, reads and
    // writes. A personal token only reads.
    const tokenEmail = bearerApi
      ? ((await authenticateApiBearerToken(
          options.app,
          c.req.raw,
          bearerApi,
        )) ??
        (c.req.method === "GET" || c.req.method === "HEAD"
          ? await authenticatePersonalToken(options.app, bearerApi)
          : undefined))
      : undefined;
    const session =
      browserSession ??
      (tokenEmail ? dashboardBearerSession(tokenEmail) : null);
    if (!session) {
      return unauthorized(c.req.raw, basePath, canonicalBaseURL, {
        authenticatedRoutes,
      });
    }
    if (!dashboardSessionIsAuthorized(session, allowedDomains)) {
      return forbidden(c.req.raw, agentName);
    }
    const sanitizedSession = sanitizeDashboardSession(session);
    c.set("authSession", sanitizedSession);
    // Resolve the canonical user only for authenticated API requests. Page
    // routes resolve it themselves for the embedded core data.
    if (pathname.startsWith("/api/") || appRoute) {
      c.set("viewer", await resolveSessionViewer(sanitizedSession));
    }
    await next();
    return undefined;
  };

  app.use("*", requireAuth);
  // Core detail reads set a version token before they build the report. Mock
  // reporting has no stored version, so it revalidates on content instead.
  // Mock reads skip the core routes and their `revalidateContent`.
  if (options.mockConversations) {
    for (const path of ["/api/threads", ...REVALIDATED_READ_PATHS]) {
      app.use(path, revalidateContent);
    }
    app.use("/api/threads/:threadId", revalidateThread);
  }

  for (const route of authenticatedRoutes) {
    const handler = (c: Context<{ Variables: Variables }>) => {
      const viewer = c.get("viewer");
      if (!viewer) {
        throw new Error("Authenticated app route has no resolved user");
      }
      return route.handler(c.req.raw, viewer);
    };
    const methods =
      typeof route.method === "string"
        ? [route.method]
        : (route.method ?? ["ALL"]);
    const explicitMethods = methods.filter((method) => method !== "ALL");
    if (methods.includes("ALL")) {
      app.all(route.path, handler);
    } else if (explicitMethods.length > 0) {
      app.on(explicitMethods, route.path, handler);
    }
  }

  const readPageBootstrap = async (
    session: DashboardSession,
  ): Promise<DashboardBootstrap | undefined> => {
    // The embedded core data only saves the client a round trip. Without it,
    // the client reads /api/me itself, and that request reports the failure.
    try {
      return dashboardBootstrapSchema.parse({
        config: dashboardConfig(),
        me: await dashboardIdentity(
          session,
          await resolveSessionViewer(session),
        ),
      });
    } catch {
      return undefined;
    }
  };
  // The first detail read of a Conversation page starts with the page, and
  // its response ends the streamed document (`threadOpenScript`). It
  // goes through this app with the page's cookie, so it gets the auth, access
  // check, and headers of the client's own read. Any other answer than 200 is
  // left out, and the client then reads the detail itself and reports it.
  const readConversationOpenDetail = async (
    c: Context<{ Variables: Variables }>,
    path: string,
  ): Promise<ThreadOpenDetail | undefined> => {
    const headers = new Headers();
    const cookie = c.req.header("cookie");
    if (cookie) headers.set("cookie", cookie);
    const read = async () => {
      // Let the page head go out before the read's synchronous work runs.
      await new Promise((resolve) => setImmediate(resolve));
      const pending = app.fetch(
        new Request(new URL(path, c.req.url), { headers }),
      );
      // The read names the request span after the API route as it starts,
      // and the span can end before the read does.
      nameRequestRoute(c.req.method, routePath(c));
      const response = await pending;
      if (response.status !== 200) return undefined;
      return {
        body: await response.text(),
        headers: THREAD_OPEN_DETAIL_HEADERS.flatMap(
          (name): Array<[string, string]> => {
            const value = response.headers.get(name);
            return value === null ? [] : [[name, value]];
          },
        ),
        path,
      };
    };
    const timeout = AbortSignal.timeout(THREAD_OPEN_DETAIL_TIMEOUT_MS);
    try {
      return await Promise.race([
        read(),
        new Promise<undefined>((resolve) => {
          timeout.addEventListener("abort", () => resolve(undefined));
        }),
      ]);
    } catch {
      return undefined;
    }
  };
  const renderPage = async (
    c: Context<{ Variables: Variables }>,
    detailPath?: string,
  ) => {
    const conversationDetail =
      detailPath && c.req.method === "GET"
        ? readConversationOpenDetail(c, detailPath)
        : undefined;
    return renderDashboard(basePath, agentName, {
      bootstrap: await readPageBootstrap(c.get("authSession")),
      conversationDetail,
      sentry: getBrowserSentryConfig(),
    });
  };
  // The client router's `/conversations/:threadId` route, ahead of the
  // nested `/conversations/*` page route. `new` is the composer.
  app.get(
    `${basePath === "/" ? "" : basePath}/conversations/:threadId`,
    (c) => {
      const threadId = c.req.param("threadId");
      return renderPage(
        c,
        threadId === "new" ? undefined : threadOpenReadPath(threadId),
      );
    },
  );
  for (const { nested, path } of dashboardPagePaths(basePath)) {
    app.get(path, (c) => renderPage(c));
    if (nested) {
      app.get(`${path}/*`, (c) => renderPage(c));
    }
  }
  for (const route of options.pluginRoutes ?? []) {
    const { prefix } = route;
    const handler = async (c: Context<{ Variables: Variables }>) => {
      const response = await route.app.fetch(
        pluginRouteRequest(c.req.raw, prefix),
        pluginApiRouteRequestContextSchema.parse(
          pluginRouteContext(
            route.pluginName,
            c.get("authSession"),
            c.get("viewer"),
          ),
        ),
      );
      // A plugin Hono app names the request span after its own route when it
      // returns. Restore the dashboard route for the spans that end after it.
      nameRequestRoute(c.req.method, routePath(c));
      return response;
    };
    app.all(prefix, handler);
    app.all(`${prefix}/*`, handler);
  }
  if (options.mockConversations) {
    app.route("/api", createMockReportingApi());
  }
  app.route(
    "/",
    createJuniorApi({
      app: options.app,
      conversationWorkQueue: options.conversationWorkQueue,
    }),
  );
  const dashboardConfig = (): DashboardConfig => ({
    allowedDomainCount: allowedDomains.length,
    authRequired,
    authPath,
    basePath,
    sentryConversationLinks: hasSentryThreadLinks(),
    version: JUNIOR_VERSION,
  });
  app.get("/api/config", () =>
    jsonResponse(dashboardConfigSchema, dashboardConfig()),
  );
  // Mock reporting has no SQL identities, so it has no profile photos.
  const viewerAvatarUrl = async (userId: string | undefined) =>
    userId && !options.mockConversations
      ? await readViewerAvatarUrl(options.app, userId)
      : undefined;
  async function readViewerSettings(viewer: {
    email: string;
    id: string;
  }): Promise<UserSettings> {
    return (
      (options.mockConversations
        ? mockUserSettingsByEmail.get(viewer.email)
        : await readUserSettings(options.app, viewer.id)) ??
      DEFAULT_USER_SETTINGS
    );
  }
  async function dashboardIdentity(
    session: DashboardSession,
    viewer: Variables["viewer"],
  ): Promise<DashboardIdentity> {
    const avatarUrl = await viewerAvatarUrl(viewer?.id);
    return {
      ...(viewer ? await readViewerSettings(viewer) : undefined),
      user: {
        ...(avatarUrl ? { avatarUrl } : undefined),
        email: session.user.email,
        emailVerified: session.user.emailVerified,
        isAdmin: viewer?.isAdmin === true,
        name: viewer?.displayName ?? session.user.name,
      },
    };
  }
  app.get("/api/me", async (c) =>
    jsonResponse(
      dashboardIdentitySchema,
      await dashboardIdentity(c.get("authSession"), c.get("viewer")),
    ),
  );
  app.patch("/api/me", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonResponse(
        apiErrorSchema,
        { error: "Invalid request body." },
        { status: 400 },
      );
    }
    const parsed = dashboardProfileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        apiErrorSchema,
        { error: "Invalid request body." },
        { status: 400 },
      );
    }
    const viewer = c.get("viewer");
    if (!viewer) {
      return jsonResponse(
        apiErrorSchema,
        { error: "Authentication required." },
        { status: 401 },
      );
    }
    const session = c.get("authSession");
    const { displayName, ...settings } = parsed.data;
    // Parsed bodies omit settings the request did not send.
    const changesSettings = Object.keys(settings).length > 0;
    // Mock reporting keeps profile edits process-local and out of SQL.
    if (options.mockConversations) {
      if (displayName !== undefined) {
        mockDisplayNamesByEmail.set(viewer.email, displayName);
      }
      if (changesSettings) {
        mockUserSettingsByEmail.set(viewer.email, {
          ...(await readViewerSettings(viewer)),
          ...settings,
        });
      }
      return jsonResponse(dashboardIdentitySchema, {
        ...(await readViewerSettings(viewer)),
        user: {
          email: session.user.email,
          emailVerified: session.user.emailVerified,
          isAdmin: viewer.isAdmin === true,
          name: mockDisplayNamesByEmail.get(viewer.email) ?? viewer.displayName,
        },
      });
    }
    const updated =
      displayName === undefined
        ? viewer
        : await updateViewerDisplayName(options.app, viewer.id, displayName);
    if (!updated) {
      return jsonResponse(
        apiErrorSchema,
        { error: "User not found." },
        { status: 404 },
      );
    }
    const avatarUrl = await viewerAvatarUrl(updated.id);
    const savedSettings = changesSettings
      ? await updateUserSettings(options.app, viewer.id, settings)
      : await readUserSettings(options.app, viewer.id);
    if (!savedSettings) {
      return jsonResponse(
        apiErrorSchema,
        { error: "User not found." },
        { status: 404 },
      );
    }
    return jsonResponse(dashboardIdentitySchema, {
      ...savedSettings,
      user: {
        ...(avatarUrl ? { avatarUrl } : undefined),
        email: session.user.email,
        emailVerified: session.user.emailVerified,
        isAdmin: updated.isAdmin === true,
        name: updated.displayName ?? session.user.name,
      },
    });
  });
  app.get(DASHBOARD_AVATAR_HEADER_PATH, () => {
    return new Response(readDashboardAvatarHeader(), {
      headers: {
        "cache-control": "public, max-age=0, must-revalidate",
        "content-type": "image/png",
      },
    });
  });
  app.notFound((c) =>
    isJsonRoute(new URL(c.req.url).pathname)
      ? jsonResponse(
          apiErrorSchema,
          { error: "Resource not found." },
          { status: 404 },
        )
      : c.text("Not Found", 404),
  );

  return app;
}
