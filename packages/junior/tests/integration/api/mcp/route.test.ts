import type { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticateApiBearerToken } from "@/api/oauth/api-token";
import { JUNIOR_IOS_CLIENT } from "@/api/oauth/client-metadata";
import { createPersonalToken } from "@/personal-tokens/store";
import {
  approveMcpClient,
  connectMcpClient,
  createMcpTestApp,
  createPkce,
  exchangeMcpCode,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_ORIGIN,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_REDIRECT_URI,
  MCP_TEST_URL,
  MCP_TEST_VIEWER,
  mcpAuthorizeUrl,
  type McpTokenBody,
  openMcpConsentPage,
  readMcpCallback,
  requestMcpTokens,
  submitMcpConsent,
  withMcpClient,
  withModernMcpClient,
} from "../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../fixtures/mcp-tools";
import {
  MCP_CLIENT_ID,
  MCP_CLIENT_NAME,
  MCP_MISMATCHED_CLIENT_ID,
} from "../../../msw/handlers/mcp-client-metadata";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

const ALL_SCOPES =
  "conversations:read conversations:manage conversations:write inbox_items:read automations:read automations:manage automations:write";

async function listTools(app: Hono, token: string): Promise<Response> {
  return await app.request(MCP_TEST_URL, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

type SchemaNode = {
  anyOf?: SchemaNode[];
  const?: unknown;
  description?: string;
  items?: SchemaNode;
  oneOf?: SchemaNode[];
  properties?: Record<string, SchemaNode>;
};

function undescribedFields(node: SchemaNode, path: string): string[] {
  const branches = [...(node.anyOf ?? []), ...(node.oneOf ?? [])];
  const fields = Object.entries(node.properties ?? {}).flatMap(
    ([key, field]) => {
      const fieldPath = `${path}.${key}`;
      const described =
        field.const !== undefined ||
        field.description !== undefined ||
        [...(field.anyOf ?? []), ...(field.oneOf ?? [])].some(
          (branch) => branch.description !== undefined,
        );
      return [
        ...(described ? [] : [fieldPath]),
        ...undescribedFields(field, fieldPath),
      ];
    },
  );
  return [
    ...fields,
    ...branches.flatMap((branch) => undescribedFields(branch, path)),
    ...(node.items ? undescribedFields(node.items, `${path}[]`) : []),
  ];
}

function refresh(app: Hono, refreshToken: string): Promise<Response> {
  return requestMcpTokens(app, {
    client_id: MCP_CLIENT_ID,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    resource: MCP_TEST_URL,
  });
}

describe("remote MCP HTTP", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("connects a CIMD client and lists only the signed-in user's Conversations", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const pkce = createPkce();
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000100",
      email: MCP_TEST_VIEWER,
      title: "Viewer launch plan",
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000200",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other person's roadmap",
    });

    const challenge = await app.request(MCP_TEST_URL, { method: "POST" });
    const resourceMetadataURL = challenge.headers
      .get("www-authenticate")
      ?.match(/resource_metadata="([^"]+)"/)?.[1];
    const resource = await app.request(resourceMetadataURL ?? "");
    const resourceMetadata = (await resource.json()) as {
      authorization_servers: string[];
    };
    const server = await app.request(
      `${resourceMetadata.authorization_servers[0]}/.well-known/oauth-authorization-server`,
    );
    const serverMetadata = (await server.json()) as {
      authorization_endpoint: string;
    };

    const authorize = await app.request(
      `${serverMetadata.authorization_endpoint}?${new URL(
        mcpAuthorizeUrl({
          client_id: MCP_CLIENT_ID,
          code_challenge: pkce.challenge,
          redirect_uri: MCP_TEST_REDIRECT_URI,
          state: "client-state",
        }),
      ).searchParams.toString()}`,
    );
    const consentUrl = authorize.headers.get("location") ?? "";
    const page = await openMcpConsentPage(app, consentUrl, MCP_TEST_VIEWER);
    const otherPage = await openMcpConsentPage(
      app,
      consentUrl,
      MCP_TEST_OTHER_VIEWER,
    );
    const approved = await submitMcpConsent(app, {
      consentUrl,
      csrf: page.csrf ?? "",
      email: MCP_TEST_VIEWER,
      referrerPolicy: page.referrerPolicy,
    });
    const callback = await readMcpCallback(approved);
    const redirectPage = await approved.text();
    const issued = await exchangeMcpCode(app, {
      code: callback.searchParams.get("code") ?? "",
      verifier: pkce.verifier,
    });
    const tokens = (await issued.json()) as McpTokenBody;
    const listed = await withMcpClient(app, tokens.access_token, (client) =>
      client.callTool({ name: "searchThreads", arguments: {} }),
    );
    const rotated = await refresh(app, tokens.refresh_token);
    const rotatedTokens = (await rotated.json()) as McpTokenBody;
    const rotatedSearch = await withMcpClient(
      app,
      rotatedTokens.access_token,
      (client) =>
        client.callTool({
          name: "searchThreads",
          arguments: { q: "roadmap" },
        }),
    );

    expect(challenge.status).toBe(401);
    expect(resourceMetadata).toEqual({
      resource: MCP_TEST_URL,
      authorization_servers: [MCP_TEST_ORIGIN],
      bearer_methods_supported: ["header"],
      scopes_supported: ALL_SCOPES.split(" "),
    });
    expect(serverMetadata).toEqual({
      issuer: MCP_TEST_ORIGIN,
      authorization_endpoint: `${MCP_TEST_ORIGIN}/api/mcp/oauth/authorize`,
      token_endpoint: `${MCP_TEST_ORIGIN}/api/mcp/oauth/token`,
      scopes_supported: ALL_SCOPES.split(" "),
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
    expect(page.status).toBe(200);
    expect(page.html).toContain(`Connect ${MCP_CLIENT_NAME} to Junior`);
    expect(page.html).toContain("mcp-client.example.test");
    expect(page.contentSecurityPolicy).toMatch(/form-action 'self'$/);
    expect(otherPage.status).toBe(403);
    expect(approved.status).toBe(200);
    expect(approved.headers.get("location")).toBeNull();
    expect(approved.headers.get("cache-control")).toBe("no-store");
    expect(approved.headers.get("referrer-policy")).toBe("no-referrer");
    expect(approved.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    );
    expect(redirectPage).toContain(
      `<a href="${callback.toString().replaceAll("&", "&amp;")}">`,
    );
    expect(`${callback.origin}${callback.pathname}`).toBe(
      MCP_TEST_REDIRECT_URI,
    );
    expect(callback.searchParams.get("state")).toBe("client-state");
    expect(callback.searchParams.get("iss")).toBe(MCP_TEST_ORIGIN);
    expect(issued.status).toBe(200);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    expect(tokens).toEqual({
      access_token: expect.stringMatching(/^jr_mcp_at_/),
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^jr_mcp_rt_/),
      scope: "conversations:read",
      token_type: "Bearer",
    });
    expect(listed.structuredContent).toEqual({
      threads: [
        expect.objectContaining({
          threadId: "slack:C123:1700000000.000100",
        }),
      ],
    });
    expect(rotated.status).toBe(200);
    expect(rotatedTokens.refresh_token).not.toBe(tokens.refresh_token);
    expect(rotatedSearch).toMatchObject({
      structuredContent: { threads: [] },
    });
  });

  it("serves a 2026-07-28 client the same tools as a 2025 client", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000100",
      email: MCP_TEST_VIEWER,
      title: "Viewer launch plan",
    });
    const token = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "conversations:read",
    );
    const { modernTools, searched, protocolVersion } =
      await withModernMcpClient(app, token, async (client) => ({
        modernTools: (await client.listTools()).tools.map((tool) => tool.name),
        searched: await client.callTool({
          name: "searchThreads",
          arguments: {},
        }),
        protocolVersion: client.getNegotiatedProtocolVersion(),
      }));
    const legacyTools = await withMcpClient(app, token, async (legacy) =>
      (await legacy.listTools()).tools.map((tool) => tool.name),
    );

    expect(protocolVersion).toBe("2026-07-28");
    expect(modernTools.sort()).toEqual(legacyTools.sort());
    expect(searched.structuredContent).toEqual({
      threads: [
        expect.objectContaining({
          threadId: "slack:C123:1700000000.000100",
        }),
      ],
    });
  });

  it("signs in Junior's iOS app with no client document and its URL scheme redirect", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const pkce = createPkce();
    const [redirectUri] = JUNIOR_IOS_CLIENT.redirectUris;

    const authorize = await app.request(
      mcpAuthorizeUrl({
        client_id: JUNIOR_IOS_CLIENT.clientId,
        code_challenge: pkce.challenge,
        redirect_uri: redirectUri ?? "",
        state: "app-state",
      }),
    );
    const consentUrl = authorize.headers.get("location") ?? "";
    const page = await openMcpConsentPage(app, consentUrl, MCP_TEST_VIEWER);
    const approved = await submitMcpConsent(app, {
      consentUrl,
      csrf: page.csrf ?? "",
      email: MCP_TEST_VIEWER,
      referrerPolicy: page.referrerPolicy,
    });
    const callback = new URL(approved.headers.get("location") ?? "");
    const issued = await requestMcpTokens(app, {
      client_id: JUNIOR_IOS_CLIENT.clientId,
      code: callback.searchParams.get("code") ?? "",
      code_verifier: pkce.verifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri ?? "",
      resource: MCP_TEST_URL,
    });
    const appLinks = await app.request(
      `${MCP_TEST_ORIGIN}/.well-known/apple-app-site-association`,
    );

    expect(page.html).toContain("You’re connecting to Junior for iOS");
    expect(page.html).not.toContain("junior.sentry.dev");
    expect(approved.status).toBe(303);
    expect(page.contentSecurityPolicy).toMatch(
      /form-action 'self' junior-ios:$/,
    );
    expect(`${callback.protocol}//${callback.host}${callback.pathname}`).toBe(
      redirectUri,
    );
    expect(callback.searchParams.get("state")).toBe("app-state");
    expect(issued.status).toBe(200);
    expect(appLinks.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await appLinks.json()).toMatchObject({
      applinks: {
        details: [
          expect.objectContaining({
            appIDs: ["97JCY7859U.io.sentry.junior"],
          }),
        ],
      },
    });
  });

  it("gives only Junior's iOS app a token for the REST API, which MCP rejects", async () => {
    const { app, context } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const pkce = createPkce();
    const [redirectUri] = JUNIOR_IOS_CLIENT.redirectUris;
    const apiResource = `${MCP_TEST_ORIGIN}/api`;
    const resourceMetadata = await app.request(
      `${MCP_TEST_ORIGIN}/.well-known/oauth-protected-resource/api`,
    );
    expect(await resourceMetadata.json()).toEqual({
      authorization_servers: [`${MCP_TEST_ORIGIN}/api/oauth`],
      bearer_methods_supported: ["header"],
      resource: apiResource,
      scopes_supported: ["api"],
    });

    const authorize = await app.request(
      mcpAuthorizeUrl(
        {
          client_id: JUNIOR_IOS_CLIENT.clientId,
          code_challenge: pkce.challenge,
          redirect_uri: redirectUri ?? "",
          resource: apiResource,
          scope: "api",
        },
        "/api/oauth/authorize",
      ),
    );
    const consentUrl = authorize.headers.get("location") ?? "";
    const page = await openMcpConsentPage(app, consentUrl, MCP_TEST_VIEWER);
    const approved = await submitMcpConsent(app, {
      consentUrl,
      csrf: page.csrf ?? "",
      email: MCP_TEST_VIEWER,
      referrerPolicy: page.referrerPolicy,
    });
    const issued = await requestMcpTokens(
      app,
      {
        client_id: JUNIOR_IOS_CLIENT.clientId,
        code: (await readMcpCallback(approved)).searchParams.get("code") ?? "",
        code_verifier: pkce.verifier,
        grant_type: "authorization_code",
        redirect_uri: redirectUri ?? "",
        resource: apiResource,
      },
      "/api/oauth/token",
    );
    const tokens = (await issued.json()) as McpTokenBody;
    const refreshed = await requestMcpTokens(
      app,
      {
        client_id: JUNIOR_IOS_CLIENT.clientId,
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        resource: apiResource,
      },
      "/api/oauth/token",
    );
    const mcpRefresh = await requestMcpTokens(app, {
      client_id: JUNIOR_IOS_CLIENT.clientId,
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    });
    const { access_token: accessToken } =
      (await refreshed.json()) as McpTokenBody;
    const request = new Request(`${MCP_TEST_ORIGIN}/api/threads`);
    const otherClient = await app.request(
      mcpAuthorizeUrl(
        {
          client_id: MCP_CLIENT_ID,
          code_challenge: pkce.challenge,
          redirect_uri: MCP_TEST_REDIRECT_URI,
          resource: apiResource,
          scope: "api",
        },
        "/api/oauth/authorize",
      ),
    );
    const apiAtMcp = await app.request(
      mcpAuthorizeUrl({
        client_id: JUNIOR_IOS_CLIENT.clientId,
        code_challenge: pkce.challenge,
        redirect_uri: redirectUri ?? "",
        resource: apiResource,
        scope: "api",
      }),
    );
    const metadata = await app.request(
      `${MCP_TEST_ORIGIN}/.well-known/oauth-authorization-server/api/oauth`,
    );

    expect(await metadata.json()).toMatchObject({
      issuer: `${MCP_TEST_ORIGIN}/api/oauth`,
      authorization_endpoint: `${MCP_TEST_ORIGIN}/api/oauth/authorize`,
      token_endpoint: `${MCP_TEST_ORIGIN}/api/oauth/token`,
      scopes_supported: ["api"],
    });
    expect(mcpRefresh.status).toBe(400);
    expect(
      new URL(apiAtMcp.headers.get("location") ?? "").searchParams.get("error"),
    ).toBe("invalid_target");

    expect(page.html).toContain(
      "with the same access you have in the dashboard",
    );
    expect(tokens.scope).toBe("api");
    expect(
      await authenticateApiBearerToken(context, request, accessToken),
    ).toBe(MCP_TEST_VIEWER);
    expect((await listTools(app, accessToken)).status).toBe(401);
    expect(
      new URL(otherClient.headers.get("location") ?? "").searchParams.get(
        "error",
      ),
    ).toBe("unauthorized_client");
  });

  it("sends a denial to the client callback through the redirect page", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const authorize = await app.request(
      mcpAuthorizeUrl({
        client_id: MCP_CLIENT_ID,
        code_challenge: createPkce().challenge,
        redirect_uri: MCP_TEST_REDIRECT_URI,
        state: "client-state",
      }),
    );
    const consentUrl = authorize.headers.get("location") ?? "";
    const page = await openMcpConsentPage(app, consentUrl, MCP_TEST_VIEWER);
    const denied = await submitMcpConsent(app, {
      action: "deny",
      consentUrl,
      csrf: page.csrf ?? "",
      email: MCP_TEST_VIEWER,
      referrerPolicy: page.referrerPolicy,
    });
    const callback = await readMcpCallback(denied);

    expect(denied.status).toBe(200);
    expect(denied.headers.get("referrer-policy")).toBe("no-referrer");
    expect(`${callback.origin}${callback.pathname}`).toBe(
      MCP_TEST_REDIRECT_URI,
    );
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      error: "access_denied",
      error_description: "The user denied access.",
      iss: MCP_TEST_ORIGIN,
      state: "client-state",
    });
  });

  it("rejects a personal token", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const personal = await createPersonalToken(testApp(), {
      email: MCP_TEST_VIEWER,
      name: "MCP rejected token",
    });

    const response = await listTools(app, personal.token);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", resource_metadata="${MCP_TEST_ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="${ALL_SCOPES}"`,
    );
  });

  it.each([
    { allowedDomains: ["other.example"], status: 401 },
    {
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
      allowedEmails: ["other@example.com"],
      status: 401,
    },
    {
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
      allowedEmails: [MCP_TEST_VIEWER],
      status: 200,
    },
  ])(
    "checks on each request that the person of a token is allowed: %j",
    async ({ status, ...options }) => {
      const { app } = await createMcpTestApp(options);
      const tokens = (await (
        await exchangeMcpCode(app, await approveMcpClient(app, MCP_TEST_VIEWER))
      ).json()) as McpTokenBody;

      expect((await listTools(app, tokens.access_token)).status).toBe(status);
    },
  );

  it("ends a grant 30 days after consent even when it is refreshed", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const day = 24 * 60 * 60 * 1000;
    const startMs = Date.now();
    const tokens = (await (
      await exchangeMcpCode(app, await approveMcpClient(app, MCP_TEST_VIEWER))
    ).json()) as McpTokenBody;

    vi.useFakeTimers({ now: startMs + 29 * day, toFake: ["Date"] });
    const refreshed = (await (
      await refresh(app, tokens.refresh_token)
    ).json()) as McpTokenBody;
    vi.setSystemTime(startMs + 31 * day);
    const afterEnd = await refresh(app, refreshed.refresh_token);

    expect(refreshed.refresh_token).toMatch(/^jr_mcp_rt_/);
    expect(afterEnd.status).toBe(400);
    await expect(afterEnd.json()).resolves.toMatchObject({
      error: "invalid_grant",
    });
  });

  it("revokes the grant when a code or a rotated refresh token is reused", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const approval = await approveMcpClient(app, MCP_TEST_VIEWER);
    const first = (await (
      await exchangeMcpCode(app, approval)
    ).json()) as McpTokenBody;
    const reusedCode = await exchangeMcpCode(app, approval);
    const afterCodeReuse = await refresh(app, first.refresh_token);

    const second = (await (
      await exchangeMcpCode(app, await approveMcpClient(app, MCP_TEST_VIEWER))
    ).json()) as McpTokenBody;
    const rotatedOnce = (await (
      await refresh(app, second.refresh_token)
    ).json()) as McpTokenBody;
    const racedRefresh = await refresh(app, second.refresh_token);
    const rotated = (await (
      await refresh(app, rotatedOnce.refresh_token)
    ).json()) as McpTokenBody;
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] });
    const reusedRefresh = await refresh(app, rotatedOnce.refresh_token);
    const afterRefreshReuse = await refresh(app, rotated.refresh_token);
    const revokedAccess = await listTools(app, rotated.access_token);

    expect(reusedCode.status).toBe(400);
    await expect(reusedCode.json()).resolves.toMatchObject({
      error: "invalid_grant",
    });
    expect(afterCodeReuse.status).toBe(400);
    expect(racedRefresh.status).toBe(400);
    expect(rotated.access_token).toMatch(/^jr_mcp_at_/);
    expect(reusedRefresh.status).toBe(400);
    await expect(reusedRefresh.json()).resolves.toMatchObject({
      error: "invalid_grant",
    });
    expect(afterRefreshReuse.status).toBe(400);
    expect(revokedAccess.status).toBe(401);
  });

  it.each([
    [
      "a private IP client ID",
      "https://10.0.0.5/client.json",
      MCP_TEST_REDIRECT_URI,
    ],
    [
      "a document for another client ID",
      MCP_MISMATCHED_CLIENT_ID,
      MCP_TEST_REDIRECT_URI,
    ],
    ["an unregistered redirect URI", MCP_CLIENT_ID, "https://evil.example/cb"],
  ])(
    "shows an error without redirecting for %s",
    async (_, clientId, redirectUri) => {
      const { app } = await createMcpTestApp({
        allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
      });

      const response = await app.request(
        mcpAuthorizeUrl({
          client_id: clientId,
          code_challenge: createPkce().challenge,
          redirect_uri: redirectUri,
        }),
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      await expect(response.text()).resolves.toContain(
        "This app cannot connect",
      );
    },
  );

  it("shows the requested scopes and lists only their tools", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const everyScope = await approveMcpClient(app, MCP_TEST_VIEWER, "");
    const everyTokens = (await (
      await exchangeMcpCode(app, everyScope)
    ).json()) as McpTokenBody;
    const readOnly = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "conversations:read",
    );
    const toolNames = async (token: string) =>
      (await withMcpClient(app, token, (client) => client.listTools())).tools
        .map((tool) => tool.name)
        .sort();
    const invalidScope = await app.request(
      mcpAuthorizeUrl({
        client_id: MCP_CLIENT_ID,
        code_challenge: createPkce().challenge,
        redirect_uri: MCP_TEST_REDIRECT_URI,
        scope: "conversations:delete",
      }),
    );
    const widenedRefresh = await requestMcpTokens(app, {
      client_id: MCP_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: everyTokens.refresh_token,
      resource: MCP_TEST_URL,
      scope: "conversations:read",
    });

    for (const scope of ALL_SCOPES.split(" ")) {
      expect(everyScope.consentHtml).toContain(scope);
    }
    expect(everyTokens.scope).toBe(ALL_SCOPES);
    expect(await toolNames(everyTokens.access_token)).toEqual([
      "activateAutomationVersion",
      "archiveThreads",
      "cancelQueuedMessages",
      "createAutomation",
      "createSpace",
      "createThread",
      "deleteAutomation",
      "getAutomation",
      "getCurrentUser",
      "getInboxItem",
      "getThread",
      "joinThread",
      "leaveThread",
      "listAutomationRuns",
      "listAutomationVersions",
      "listThreadMessages",
      "markThreadRead",
      "pinThread",
      "removeSpace",
      "runAutomationNow",
      "searchAutomations",
      "searchInboxItems",
      "searchThreads",
      "sendMessage",
      "setAutomationLifecycle",
      "setThreadAutoArchive",
      "stopThread",
      "updateAutomation",
      "updateSpace",
      "updateThread",
    ]);
    expect(await toolNames(readOnly)).toEqual([
      "getCurrentUser",
      "getThread",
      "listThreadMessages",
      "searchThreads",
    ]);
    expect(
      new URL(invalidScope.headers.get("location") ?? "").searchParams.get(
        "error",
      ),
    ).toBe("invalid_scope");
    await expect(widenedRefresh.json()).resolves.toMatchObject({
      error: "invalid_scope",
    });
  });

  it("reads the old review_items:read scope as inbox_items:read", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const tokens = (await (
      await exchangeMcpCode(
        app,
        await approveMcpClient(app, MCP_TEST_VIEWER, "review_items:read"),
      )
    ).json()) as McpTokenBody;
    const refreshed = await requestMcpTokens(app, {
      client_id: MCP_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      resource: MCP_TEST_URL,
      scope: "review_items:read",
    });

    expect(tokens.scope).toBe("inbox_items:read");
    expect(
      (
        await withMcpClient(app, tokens.access_token, (client) =>
          client.listTools(),
        )
      ).tools
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(["getInboxItem", "searchInboxItems"]);
    expect(refreshed.status).toBe(200);
  });

  it("describes every input field of every tool", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const tokens = (await (
      await exchangeMcpCode(
        app,
        await approveMcpClient(app, MCP_TEST_VIEWER, ""),
      )
    ).json()) as McpTokenBody;
    const { tools } = await withMcpClient(app, tokens.access_token, (client) =>
      client.listTools(),
    );

    expect(
      tools.flatMap((tool) =>
        undescribedFields(tool.inputSchema as SchemaNode, tool.name),
      ),
    ).toEqual([]);
  });

  it("does not mount when dashboard sign-in is not required", async () => {
    const { app } = await createMcpTestApp({
      dashboard: { authRequired: false, baseURL: MCP_TEST_ORIGIN },
    });

    const response = await app.request(MCP_TEST_URL, { method: "POST" });
    const metadata = await app.request(
      `${MCP_TEST_ORIGIN}/.well-known/oauth-authorization-server`,
    );
    const consent = await app.request(
      `${MCP_TEST_ORIGIN}/_junior/mcp/authorize/${"a".repeat(43)}`,
    );

    expect(response.status).toBe(404);
    expect(metadata.status).toBe(404);
    expect(consent.status).toBe(404);
  });
});
