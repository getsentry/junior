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
  THREAD_VERSION_HEADER,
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
const THREAD_OPEN_DETAIL_TIMEOUT_MS = 10_000;
const THREAD_OPEN_DETAIL_HEADERS = [
  THREAD_DETAIL_VERSION_HEADER,
  THREAD_VERSION_HEADER,
  DASHBOARD_BUILD_HEADER,
];
const mockDisplayNamesByEmail = new Map<string, string>();
const mockUserSettingsByEmail = new Map<string, UserSettings>();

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
  agentName: string;
  basePath?: string;
  baseURL?: string;
  authPath?: string;
  authRequired?: boolean;
  auth?: DashboardAuth;
  mockConversations?: boolean | undefined;
}

interface DashboardRuntimeOptions extends JuniorDashboardOptions {
  app: AppContext;
  allowedDomains?: string[];
  authenticatedRoutes?: readonly AuthenticatedRoute[];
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

function isPluginRoute(pathname: string): boolean {
  return pathname.startsWith("/api/plugins/");
}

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

function pluginRouteRequest(request: Request, prefix: string): Request {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const nextPath =
    pathname === prefix ? "/" : pathname.slice(prefix.length) || "/";
  url.pathname = nextPath.startsWith("/") ? nextPath : `/${nextPath}`;
  return new Request(url, request);
}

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

  const auth = options.auth;
  if (authRequired && !auth) {
    throw new Error("Dashboard auth requires the core sign-in session");
  }
  const app = new Hono<{ Variables: Variables }>();
  const authenticatedRoutes = options.authenticatedRoutes ?? [];
  app.use("*", routeNameMiddleware());
  app.use("*", async function dashboardVersionHeader(c, next) {
    await next();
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

  const resolveSessionViewer = async (session: DashboardSession) => {
    const email = verifiedDashboardSessionEmail(session);
    if (!email) {
      throw new Error("Authenticated dashboard session has no verified email");
    }
    const viewer = options.mockConversations
      ? mockViewerFromSession(session)
      : await resolveViewerUser(options.app, email);
    if (!viewer) {
      throw new Error("Authenticated dashboard user could not be resolved");
    }
    return viewer;
  };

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
    if (pathname.startsWith("/api/") || appRoute) {
      c.set("viewer", await resolveSessionViewer(sanitizedSession));
    }
    await next();
    return undefined;
  };

  app.use("*", requireAuth);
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
  const readConversationOpenDetail = async (
    c: Context<{ Variables: Variables }>,
    path: string,
  ): Promise<ThreadOpenDetail | undefined> => {
    const headers = new Headers();
    const cookie = c.req.header("cookie");
    if (cookie) headers.set("cookie", cookie);
    const read = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      const pending = app.fetch(
        new Request(new URL(path, c.req.url), { headers }),
      );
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
    const changesSettings = Object.keys(settings).length > 0;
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
