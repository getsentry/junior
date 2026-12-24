import { createHash, randomBytes } from "node:crypto";
import {
  Client as ModernClient,
  StreamableHTTPClientTransport as ModernClientTransport,
} from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import type { JuniorApp, JuniorAppOptions } from "@/app";
import { OAUTH_SERVERS, type OAuthServer } from "@/api/oauth/metadata";
import { resolveViewerUser } from "@/chat/identities/viewer";
import type { CreateDashboardApp } from "@/dashboard-routes";
import { MCP_CLIENT_ID } from "../msw/handlers/mcp-client-metadata";
import { createTestApp } from "./test-app";
import { createTestBuild } from "./test-build";

export const MCP_TEST_ORIGIN = "http://junior.test";
export const MCP_TEST_URL = `${MCP_TEST_ORIGIN}/api/mcp`;
export const MCP_TEST_ALLOWED_DOMAINS = ["example.com"];
export const MCP_TEST_VIEWER = "mcp-viewer@example.com";
export const MCP_TEST_OTHER_VIEWER = "mcp-other@example.com";
export const MCP_TEST_REDIRECT_URI = "http://127.0.0.1:53682/callback";
const TEST_VIEWER_COOKIE = "junior_test_viewer";

export function mcpTestUrl(server: OAuthServer): string {
  return `${MCP_TEST_ORIGIN}${OAUTH_SERVERS[server].resourcePath}`;
}

export const createCookieSignInDashboardApp: CreateDashboardApp = (
  dashboardOptions,
) => {
  const app = new Hono();
  for (const route of dashboardOptions.authenticatedRoutes ?? []) {
    app.on(["GET", "POST"], route.path, async (c) => {
      const email = c.req
        .header("cookie")
        ?.match(new RegExp(`${TEST_VIEWER_COOKIE}=([^;]+)`))?.[1];
      if (!email) return new Response("Unauthorized", { status: 401 });
      const user = await resolveViewerUser(
        dashboardOptions.app,
        decodeURIComponent(email),
      );
      if (!user) throw new Error("MCP test viewer could not be resolved");
      return await route.handler(c.req.raw, user);
    });
  }
  return app;
};

export async function createMcpTestApp(
  options: JuniorAppOptions = {},
): Promise<JuniorApp> {
  return await createTestApp({
    ...options,
    build: await createTestBuild({
      botName: "Junior",
      createDashboardApp: createCookieSignInDashboardApp,
      dashboard: { baseURL: MCP_TEST_ORIGIN },
    }),
  });
}

export function viewerCookie(email: string): string {
  return `${TEST_VIEWER_COOKIE}=${encodeURIComponent(email)}`;
}

export async function withMcpClient<T>(
  app: Hono,
  accessToken: string,
  run: (client: Client) => Promise<T>,
  server: OAuthServer = "mcp",
): Promise<T> {
  const client = new Client({ name: "junior-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(mcpTestUrl(server)),
    {
      fetch: async (input, init) => await app.fetch(new Request(input, init)),
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    },
  );
  await client.connect(transport);
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

export async function withModernMcpClient<T>(
  app: Hono,
  accessToken: string,
  run: (client: ModernClient, events: EventsClientExtension) => Promise<T>,
): Promise<T> {
  const events = new EventsClientExtension({ pollIntervalFloorMs: 1 });
  const client = new ModernClient(
    { name: "junior-mcp-test", version: "1.0.0" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      extensions: [events],
    },
  );
  await client.connect(
    new ModernClientTransport(new URL(MCP_TEST_URL), {
      fetch: async (input, init) => await app.fetch(new Request(input, init)),
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  try {
    return await run(client, events);
  } finally {
    await client.close();
  }
}

export type McpTokenBody = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
  token_type: string;
};

export function createPkce(): { challenge: string; verifier: string } {
  const verifier = randomBytes(32).toString("base64url");
  return {
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    verifier,
  };
}

export function mcpAuthorizeUrl(
  params: Record<string, string>,
  path = "/api/mcp/oauth/authorize",
): string {
  const url = new URL(`${MCP_TEST_ORIGIN}${path}`);
  for (const [name, value] of Object.entries({
    response_type: "code",
    code_challenge_method: "S256",
    scope: "conversations:read",
    resource: MCP_TEST_URL,
    ...params,
  })) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

export async function openMcpConsentPage(
  app: Hono,
  consentUrl: string,
  email: string,
): Promise<{
  contentSecurityPolicy: string | null;
  csrf?: string | undefined;
  html: string;
  referrerPolicy: string | null;
  status: number;
}> {
  const response = await app.request(consentUrl, {
    headers: { cookie: viewerCookie(email) },
  });
  const html = await response.text();
  return {
    contentSecurityPolicy: response.headers.get("content-security-policy"),
    csrf: html.match(/name="csrf" value="([^"]+)"/)?.[1],
    html,
    referrerPolicy: response.headers.get("referrer-policy"),
    status: response.status,
  };
}

export async function submitMcpConsent(
  app: Hono,
  args: {
    action?: "approve" | "deny";
    consentUrl: string;
    csrf: string;
    email: string;
    referrerPolicy: string | null;
  },
): Promise<Response> {
  return await app.request(args.consentUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: viewerCookie(args.email),
      origin: args.referrerPolicy === "no-referrer" ? "null" : MCP_TEST_ORIGIN,
    },
    body: new URLSearchParams({
      action: args.action ?? "approve",
      csrf: args.csrf,
    }),
  });
}

export async function readMcpCallback(response: Response): Promise<URL> {
  const location = response.headers.get("location");
  if (location) return new URL(location);
  const html = await response.clone().text();
  const target = html.match(
    /<meta http-equiv="refresh" content="0;url=([^"]+)"/,
  )?.[1];
  if (!target) throw new Error("MCP consent returned no callback");
  return new URL(target.replaceAll("&amp;", "&"));
}

export async function requestMcpTokens(
  app: Hono,
  params: Record<string, string>,
  path = "/api/mcp/oauth/token",
): Promise<Response> {
  return await app.request(`${MCP_TEST_ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

export async function approveMcpClient(
  app: Hono,
  email: string,
  scope = "conversations:read",
  server: OAuthServer = "mcp",
): Promise<{ code: string; consentHtml: string; verifier: string }> {
  const pkce = createPkce();
  const authorize = await app.request(
    mcpAuthorizeUrl(
      {
        client_id: MCP_CLIENT_ID,
        code_challenge: pkce.challenge,
        redirect_uri: MCP_TEST_REDIRECT_URI,
        resource: mcpTestUrl(server),
        scope,
      },
      OAUTH_SERVERS[server].authorizePath,
    ),
  );
  const consentUrl = authorize.headers.get("location") ?? "";
  const page = await openMcpConsentPage(app, consentUrl, email);
  const approved = await submitMcpConsent(app, {
    consentUrl,
    csrf: page.csrf ?? "",
    email,
    referrerPolicy: page.referrerPolicy,
  });
  const code = (await readMcpCallback(approved)).searchParams.get("code");
  if (!code) throw new Error("MCP consent returned no code");
  return { code, consentHtml: page.html, verifier: pkce.verifier };
}

export function exchangeMcpCode(
  app: Hono,
  args: { code: string; verifier: string },
  server: OAuthServer = "mcp",
): Promise<Response> {
  return requestMcpTokens(
    app,
    {
      client_id: MCP_CLIENT_ID,
      code: args.code,
      code_verifier: args.verifier,
      grant_type: "authorization_code",
      redirect_uri: MCP_TEST_REDIRECT_URI,
      resource: mcpTestUrl(server),
    },
    OAUTH_SERVERS[server].tokenPath,
  );
}

export async function connectMcpClient(
  app: Hono,
  email: string,
  scope = "",
  server: OAuthServer = "mcp",
): Promise<string> {
  const response = await exchangeMcpCode(
    app,
    await approveMcpClient(app, email, scope, server),
    server,
  );
  return ((await response.json()) as McpTokenBody).access_token;
}

export async function callMcpTool(
  app: Hono,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  server: OAuthServer = "mcp",
) {
  return await withMcpClient(
    app,
    token,
    (client) => client.callTool({ name, arguments: args }),
    server,
  );
}

export async function connectMcpTools(
  email = MCP_TEST_VIEWER,
  scope = "",
  appOptions: JuniorAppOptions = {},
) {
  const { app } = await createMcpTestApp({
    ...appOptions,
    allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
  });
  const token = await connectMcpClient(app, email, scope);
  return (name: string, args: Record<string, unknown> = {}) =>
    callMcpTool(app, token, name, args);
}
