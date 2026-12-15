import { THREAD_DETAIL_VERSION_HEADER } from "@sentry/junior/api/schema";
import { exampleDashboardAuthRequired } from "./dashboard.ts";

export interface FetchApp<Rest extends unknown[]> {
  fetch(request: Request, ...rest: Rest): Response | Promise<Response>;
}

const LIVE_PARAM = "live";
const DEMO_PARAM = "demo";
const TOKEN_COOKIE = "junior_live_token";
const AUTH_PATH = "/api/auth";
const BUILD_HEADER = "x-junior-dashboard-build";
const DROPPED_RESPONSE_HEADERS = [
  "content-encoding",
  "content-length",
  "set-cookie",
  "transfer-encoding",
];
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "if-none-match",
  "range",
  THREAD_DETAIL_VERSION_HEADER,
];

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function errorResponse(error: string, headers?: HeadersInit): Response {
  return Response.json({ error }, { headers: headers ?? {}, status: 403 });
}

function tokenCookie(request: Request, token?: string): string {
  const secure =
    new URL(request.url).protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";
  const value = token ? encodeURIComponent(token) : "";
  const clear = token ? "" : "; Max-Age=0";
  return `${TOKEN_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax${clear}${secure ? "; Secure" : ""}`;
}

function livePreviewToken(request: Request): string | undefined {
  for (const pair of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...value] = pair.trim().split("=");
    if (name === TOKEN_COOKIE) {
      return decodeURIComponent(value.join("=")).trim() || undefined;
    }
  }
  return undefined;
}

async function liveDeploymentAccepts(
  token: string,
  origin: string,
): Promise<boolean> {
  const me = await fetch(new URL("/api/me", origin), {
    headers: { authorization: `Bearer ${token}` },
  });
  return me.ok;
}

async function proxyRequest(
  request: Request,
  origin: string,
  token: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse("Live data in a Preview is read-only.");
  }
  const url = new URL(request.url);
  const headers = new Headers({ authorization: `Bearer ${token}` });
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const upstream = await fetch(
    new URL(`${url.pathname}${url.search}`, origin),
    {
      headers,
      method: request.method,
      signal: request.signal,
    },
  );
  if (upstream.status === 401) {
    return errorResponse(
      `${new URL(origin).host} rejected the personal token.`,
      { "set-cookie": tokenCookie(request) },
    );
  }
  const responseHeaders = new Headers(upstream.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) responseHeaders.delete(name);
  responseHeaders.delete(BUILD_HEADER);
  return new Response(upstream.body, {
    headers: responseHeaders,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}

function livePreviewPage(
  request: Request,
  origin: string,
  error?: { message: string; status: number },
  headers?: Record<string, string>,
): Response {
  const host = escapeHtml(new URL(origin).host);
  const tokensUrl = new URL("/settings/api-tokens", origin).href;
  const pasteUrl = new URL(tokensUrl);
  pasteUrl.searchParams.set(
    "name",
    `Live preview on ${new URL(request.url).host}`,
  );
  const connect = `this.href=${JSON.stringify(`${tokensUrl}?preview=`)}+encodeURIComponent(location.origin)`;
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Live data</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem;">
  <h1>Live data from ${host}</h1>
  ${error ? `<p role="alert">${escapeHtml(error.message)}</p>` : ""}
  <p><a href="${escapeHtml(tokensUrl)}" onclick="${escapeHtml(connect)}">Connect to ${host}</a>. This works when Junior made this Preview for you. Live data is read-only.</p>
  <form method="post" action="/?${LIVE_PARAM}">
    <label>Or paste a <a href="${escapeHtml(pasteUrl.href)}">personal token from ${host}</a>
      <input name="token" required autocomplete="off" style="display:block;width:100%;margin:0.5rem 0;font:inherit" /></label>
    <button type="submit">Use token</button>
  </form>
  <p><a href="/?${DEMO_PARAM}">Use demo data</a></p>
</body>
</html>`,
    {
      headers: {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
        ...headers,
      },
      status: error?.status ?? 200,
    },
  );
}

async function acceptLivePreviewToken(
  request: Request,
  origin: string,
): Promise<Response> {
  const url = new URL(request.url);
  const sender = request.headers.get("origin");
  const senderHost = sender && URL.canParse(sender) ? new URL(sender).host : "";
  if (sender !== origin && senderHost !== url.host) {
    return livePreviewPage(request, origin, {
      message: "Request blocked. Connect again from this page.",
      status: 403,
    });
  }
  let token = "";
  try {
    const value = (await request.formData()).get("token");
    token = typeof value === "string" ? value.trim() : "";
  } catch {}
  if (!token || !(await liveDeploymentAccepts(token, origin))) {
    return livePreviewPage(request, origin, {
      message: `${new URL(origin).host} rejected the personal token.`,
      status: 403,
    });
  }
  return new Response(null, {
    headers: { location: "/", "set-cookie": tokenCookie(request, token) },
    status: 303,
  });
}

async function startLivePreview(
  request: Request,
  origin: string,
): Promise<Response> {
  if (request.method === "POST") {
    return await acceptLivePreviewToken(request, origin);
  }
  const token = livePreviewToken(request);
  if (!token) return livePreviewPage(request, origin);
  if (await liveDeploymentAccepts(token, origin)) {
    return Response.redirect(new URL("/", request.url), 302);
  }
  return livePreviewPage(request, origin, undefined, {
    "set-cookie": tokenCookie(request),
  });
}

function stopLivePreview(request: Request): Response {
  return new Response(null, {
    headers: { location: "/", "set-cookie": tokenCookie(request) },
    status: 302,
  });
}

async function withPreviewBanner(
  response: Response,
  origin: string,
  live: boolean,
): Promise<Response> {
  const host = escapeHtml(new URL(origin).host);
  const liveLink = `<a href="${escapeHtml(origin)}" onclick="this.href=${escapeHtml(JSON.stringify(origin))}+location.pathname+location.search" style="color:inherit;text-decoration:underline">${host}</a>`;
  const text = live
    ? `You are seeing a preview of ${liveLink}. Read-only. <a href="/?${DEMO_PARAM}" style="color:inherit;text-decoration:underline">Use demo data</a>`
    : `Demo data. <a href="/?${LIVE_PARAM}" style="color:inherit;text-decoration:underline">Use live data from ${host}</a>`;
  const banner = `<style>#junior-preview-banner{position:fixed;z-index:2147483647;left:0.75rem;bottom:calc(0.75rem + env(safe-area-inset-bottom));max-width:18.5rem;display:flex;gap:0.5rem;align-items:center;padding:0.375rem 0.75rem;border-radius:0.75rem;background:#6c5fc7;color:#fff;font:600 12px/1.4 system-ui,sans-serif;box-shadow:0 2px 8px rgb(0 0 0 / 0.3)}@media (min-width:768px){#junior-preview-banner{bottom:calc(4.75rem + env(safe-area-inset-bottom))}}@media (min-width:768px) and (min-height:45rem){#junior-preview-banner{bottom:calc(5.75rem + env(safe-area-inset-bottom))}}</style><div id="junior-preview-banner" role="status"><span>${text}</span><button type="button" aria-label="Hide" onclick="this.parentElement.remove()" style="all:unset;cursor:pointer;font-size:14px;line-height:1">×</button></div>`;
  const script = live
    ? "<script>delete window.__JUNIOR_DASHBOARD_BOOTSTRAP__;</script>"
    : "";
  const html = (await response.text()).replace(
    "</body>",
    `${banner}${script}</body>`,
  );
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(html, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

export function withLivePreview<Rest extends unknown[]>(
  app: FetchApp<Rest>,
  liveOrigin: string,
): FetchApp<Rest> {
  const origin = new URL(liveOrigin).origin;
  return {
    async fetch(request, ...rest) {
      const url = new URL(request.url);
      if (url.pathname === "/" && url.searchParams.has(LIVE_PARAM)) {
        return startLivePreview(request, origin);
      }
      if (url.pathname === "/" && url.searchParams.has(DEMO_PARAM)) {
        return stopLivePreview(request);
      }
      const token = livePreviewToken(request);
      if (
        token &&
        url.pathname.startsWith("/api/") &&
        url.pathname !== AUTH_PATH &&
        !url.pathname.startsWith(`${AUTH_PATH}/`)
      ) {
        return proxyRequest(request, origin, token);
      }
      const response = await app.fetch(request, ...rest);
      return request.method === "GET" &&
        response.headers.get("content-type")?.startsWith("text/html")
        ? withPreviewBanner(response, origin, Boolean(token))
        : response;
    },
  };
}

export function withExampleLivePreview<Rest extends unknown[]>(
  app: FetchApp<Rest>,
): FetchApp<Rest> {
  const liveOrigin = process.env["JUNIOR_DASHBOARD_LIVE_ORIGIN"]?.trim();
  if (!liveOrigin) return app;
  if (exampleDashboardAuthRequired()) {
    throw new Error(
      "JUNIOR_DASHBOARD_LIVE_ORIGIN requires dashboard auth to be off",
    );
  }
  return withLivePreview(app, liveOrigin);
}
