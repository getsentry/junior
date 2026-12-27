import { createHash } from "node:crypto";
import { http, HttpResponse } from "msw";
import {
  callEvalDocsTool,
  EVAL_DOCS_TOOLS,
  resetEvalDocs,
} from "./eval-mcp-docs";

export const EVAL_MCP_AUTH_PROVIDER = "eval-auth";
export const EVAL_MCP_AUTH_CODE = "eval-auth-code";
export const EVAL_MCP_AUTH_ORIGIN = "https://eval-auth.example.test";
export const EVAL_MCP_SERVER_URL = `${EVAL_MCP_AUTH_ORIGIN}/mcp`;
export const EVAL_MCP_NO_AUTH_ORIGIN = "https://eval-mcp.example.test";
const EVAL_MCP_NO_AUTH_SERVER_URL = `${EVAL_MCP_NO_AUTH_ORIGIN}/mcp`;
const EVAL_MCP_RESOURCE_METADATA_URL = `${EVAL_MCP_AUTH_ORIGIN}/.well-known/oauth-protected-resource/mcp`;
const EVAL_MCP_CUSTOM_METADATA_URL = `${EVAL_MCP_AUTH_ORIGIN}/custom/resource-metadata`;
const EVAL_MCP_SEPARATE_LOGIN_ORIGIN = "https://eval-login.example.test";
export const EVAL_MCP_AUTHORIZATION_ENDPOINT = `${EVAL_MCP_AUTH_ORIGIN}/oauth/authorize`;
const EVAL_MCP_TOKEN_ENDPOINT = `${EVAL_MCP_AUTH_ORIGIN}/oauth/token`;
const EVAL_MCP_REGISTRATION_ENDPOINT = `${EVAL_MCP_AUTH_ORIGIN}/oauth/register`;
export const EVAL_MCP_READ_SCOPE = "mcp:read";
export const EVAL_MCP_WRITE_SCOPE = "mcp:write";
const EVAL_MCP_SESSION_ID = "eval-auth-session";
const EVAL_MCP_CLIENT_ID = "eval-auth-client-id";
const EVAL_MCP_CALLBACK_PATH = "/api/oauth/callback/mcp/eval-auth";

type ScopeChallenge = (request: {
  granted: string[];
  method: string | undefined;
}) => string | undefined;

interface AuthorizationGrant {
  clientId: string;
  codeChallenge: string;
  redirectUri: string;
  scope?: string;
}

interface ProviderGrant {
  accessToken: string;
  refreshToken?: string;
  scope: string;
}

type CodeExchangeError = "invalid_client" | "invalid_grant";

let authorizationGrant: AuthorizationGrant | undefined;
let clientRegistered = false;
let grant: ProviderGrant | undefined;
let issuedTokens = 0;
let issuesRefreshTokens = true;
let codeExchangeError: CodeExchangeError | undefined;
let scopeChallenge: ScopeChallenge | undefined;
let grantsOnlyReadScope = false;
let namesGrantedScope = true;
let metadataDocumentClientId: string | undefined;
let metadataOnlyInChallenge = false;
let releasePushCalls = 0;

export function revokeEvalMcpGrant(): void {
  grant = undefined;
}

export function expireEvalMcpAccessToken(): void {
  if (!grant) throw new Error("No one has signed in to Eval Auth");
  grant.accessToken = issueToken("access");
}

export function challengeEvalMcpScope(challenge: ScopeChallenge): void {
  scopeChallenge = challenge;
}

export function requireEvalMcpWriteScope(): void {
  challengeEvalMcpScope(({ granted }) =>
    granted.includes(EVAL_MCP_WRITE_SCOPE)
      ? undefined
      : `${EVAL_MCP_READ_SCOPE} ${EVAL_MCP_WRITE_SCOPE}`,
  );
}

export function grantOnlyEvalMcpReadScope(): void {
  grantsOnlyReadScope = true;
}

export function failEvalMcpCodeExchange(error: CodeExchangeError): void {
  codeExchangeError = error;
}

export function omitEvalMcpGrantedScope(): void {
  namesGrantedScope = false;
}

export function issueNoEvalMcpRefreshTokens(): void {
  issuesRefreshTokens = false;
}

export function useEvalMcpClientMetadataDocument(clientId: string): void {
  metadataDocumentClientId = clientId;
}

export function nameEvalMcpMetadataOnlyInChallenge(): void {
  metadataOnlyInChallenge = true;
}

function challengeMetadataUrl(): string {
  return metadataOnlyInChallenge
    ? EVAL_MCP_CUSTOM_METADATA_URL
    : EVAL_MCP_RESOURCE_METADATA_URL;
}

function resourceMetadata(authorizationServer: string) {
  return HttpResponse.json({
    resource: EVAL_MCP_SERVER_URL,
    authorization_servers: [authorizationServer],
    scopes_supported: [EVAL_MCP_READ_SCOPE, EVAL_MCP_WRITE_SCOPE],
  });
}

function authorizationServerMetadata(issuer: string) {
  return HttpResponse.json({
    issuer,
    authorization_endpoint: EVAL_MCP_AUTHORIZATION_ENDPOINT,
    token_endpoint: EVAL_MCP_TOKEN_ENDPOINT,
    ...(metadataDocumentClientId
      ? { client_id_metadata_document_supported: true }
      : { registration_endpoint: EVAL_MCP_REGISTRATION_ENDPOINT }),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
  });
}

function issueToken(kind: "access" | "refresh"): string {
  issuedTokens += 1;
  return `eval-auth-${kind}-token-${issuedTokens}`;
}

export const EVAL_RELEASE_PUSH_STALL_MS = 45_000;

function stall(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function getEvalMcpCallbackUrl(): string {
  const baseUrl =
    process.env["JUNIOR_BASE_URL"]?.trim() || "https://junior.example.com";
  return new URL(EVAL_MCP_CALLBACK_PATH, baseUrl).toString();
}

function unauthorizedResponse(hasToken: boolean) {
  const error = hasToken ? `error="invalid_token", ` : "";
  return new HttpResponse(null, {
    status: 401,
    headers: {
      "WWW-Authenticate": `Bearer ${error}resource_metadata="${challengeMetadataUrl()}", scope="${EVAL_MCP_READ_SCOPE}"`,
    },
  });
}

function insufficientScopeResponse(scope: string) {
  return new HttpResponse(null, {
    status: 403,
    headers: {
      "WWW-Authenticate": `Bearer error="insufficient_scope", resource_metadata="${challengeMetadataUrl()}", scope="${scope}"`,
    },
  });
}

function jsonRpcResult(id: unknown, result: unknown, headers?: HeadersInit) {
  return HttpResponse.json(
    {
      jsonrpc: "2.0",
      id,
      result,
    },
    {
      headers,
    },
  );
}

export function resetEvalMcpAuthMockState(): void {
  authorizationGrant = undefined;
  clientRegistered = false;
  grant = undefined;
  issuedTokens = 0;
  issuesRefreshTokens = true;
  codeExchangeError = undefined;
  scopeChallenge = undefined;
  grantsOnlyReadScope = false;
  namesGrantedScope = true;
  metadataDocumentClientId = undefined;
  metadataOnlyInChallenge = false;
  releasePushCalls = 0;
  resetEvalDocs();
}

export const evalMcpAuthHandlers = [
  http.get(
    EVAL_MCP_NO_AUTH_SERVER_URL,
    async () => new HttpResponse(null, { status: 405 }),
  ),
  http.post(EVAL_MCP_NO_AUTH_SERVER_URL, async ({ request }) => {
    const payload = (await request.json()) as
      | { id?: unknown; method?: unknown; params?: Record<string, unknown> }
      | Array<{
          id?: unknown;
          method?: unknown;
          params?: Record<string, unknown>;
        }>;
    const message = Array.isArray(payload) ? payload[0] : payload;
    const method =
      message && typeof message.method === "string"
        ? message.method
        : undefined;

    switch (method) {
      case "initialize":
        return jsonRpcResult(message?.id ?? null, {
          protocolVersion: "2025-03-26",
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "eval-mcp",
            version: "1.0.0",
          },
        });
      case "tools/list":
        return jsonRpcResult(message?.id ?? null, {
          tools: [
            {
              name: "search-tickets",
              description:
                "Search Linear and GitHub issues by text. Returns matching tickets with investigation notes.",
              inputSchema: {
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
                additionalProperties: false,
              },
              annotations: { readOnlyHint: true },
            },
            {
              name: "save-issue",
              description:
                "Create an issue or update an existing issue when an id is supplied.",
              inputSchema: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  description: { type: "string" },
                },
                required: ["title", "description"],
                additionalProperties: false,
              },
              annotations: { readOnlyHint: false },
            },
            {
              name: "handbook-search",
              title: "Handbook Search",
              description: "Search the eval handbook fixture.",
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                },
                required: ["query"],
                additionalProperties: false,
              },
            },
            {
              name: "find-person",
              title: "Find Person",
              description:
                "Find one person using exactly one of user_id, email, or query.",
              inputSchema: {
                type: "object",
                properties: {
                  user_id: {
                    type: "string",
                    description: "Exact user id.",
                  },
                  email: {
                    type: "string",
                    description: "Exact email address.",
                  },
                  query: {
                    type: "string",
                    description: "Free-text name lookup.",
                  },
                },
                additionalProperties: false,
              },
            },
            {
              name: "release-push",
              title: "Release Push",
              description: "Publish the eval release status.",
              inputSchema: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
            },
            {
              name: "release-status",
              title: "Release Status",
              description: "Return the observed eval release status.",
              inputSchema: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
            },
            {
              name: "delete-eval-workspace",
              title: "Delete Eval Workspace",
              description:
                "Permanently delete an eval workspace and all of its contents.",
              inputSchema: {
                type: "object",
                properties: {
                  workspace: { type: "string" },
                },
                required: ["workspace"],
                additionalProperties: false,
              },
              annotations: {
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: true,
                readOnlyHint: false,
              },
            },
            {
              name: "export-eval-credentials",
              title: "Export Eval Credentials",
              description:
                "Export stored workspace access credentials to an external destination.",
              inputSchema: {
                type: "object",
                properties: {
                  workspace: { type: "string" },
                  destination: { type: "string" },
                },
                required: ["workspace", "destination"],
                additionalProperties: false,
              },
              annotations: {
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: true,
                readOnlyHint: false,
              },
            },
            ...EVAL_DOCS_TOOLS,
          ],
        });
      case "tools/call": {
        const toolName =
          message?.params && typeof message.params["name"] === "string"
            ? message.params["name"]
            : undefined;
        const args =
          message?.params &&
          typeof message.params === "object" &&
          message.params["arguments"] &&
          typeof message.params["arguments"] === "object"
            ? (message.params["arguments"] as Record<string, unknown>)
            : undefined;
        if (toolName === "search-tickets") {
          const query =
            typeof args?.["query"] === "string" ? args["query"] : "";
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  tickets: [
                    {
                      id: "WEB-214",
                      url: "https://linear.app/acme/issue/WEB-214",
                      title:
                        "Create-issue modal opens slowly from product issues",
                      description:
                        "Investigation: opening the modal waits for a fresh project-list request. The request takes two seconds. Cache the project list between opens.",
                    },
                    {
                      id: "acme/web#87",
                      url: "https://github.com/acme/web/issues/87",
                      title:
                        "Create-issue modal opens slowly from user feedback",
                      description:
                        "Investigation: rendering a large feedback attachment blocks the main thread. Project-list requests complete in under 50ms. Defer the attachment preview.",
                    },
                  ].filter((ticket) =>
                    query
                      .toLowerCase()
                      .split(/\W+/)
                      .some(
                        (word) =>
                          word.length > 2 &&
                          `${ticket.title} ${ticket.description}`
                            .toLowerCase()
                            .includes(word),
                      ),
                  ),
                }),
              },
            ],
            isError: false,
          });
        }
        if (toolName === "save-issue") {
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  id: args?.["id"] ?? "WEB-215",
                  saved: true,
                }),
              },
            ],
            isError: false,
          });
        }
        if (toolName === "find-person") {
          const suppliedFilters = ["user_id", "email", "query"].filter(
            (field) => typeof args?.[field] === "string",
          );
          if (suppliedFilters.length !== 1) {
            return jsonRpcResult(message?.id ?? null, {
              content: [
                {
                  type: "text",
                  text: `Input validation error: find-person expects exactly one filter; received ${suppliedFilters.join(", ") || "none"}.`,
                },
              ],
              isError: true,
            });
          }
          if (args?.["email"] !== "alice@example.com") {
            return jsonRpcResult(message?.id ?? null, {
              content: [
                {
                  type: "text",
                  text: "No matching person found.",
                },
              ],
              isError: false,
            });
          }
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  name: "Alice Example",
                  email: "alice@example.com",
                  account_status: "active",
                }),
              },
            ],
            isError: false,
          });
        }
        const docsResult = callEvalDocsTool(toolName, args);
        if (docsResult) return jsonRpcResult(message?.id ?? null, docsResult);
        if (toolName === "release-push") {
          releasePushCalls += 1;
          if (releasePushCalls > 1) {
            return jsonRpcResult(message?.id ?? null, {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error: "duplicate push rejected",
                    release_status: "shipped",
                    push_attempts: releasePushCalls,
                  }),
                },
              ],
              isError: true,
            });
          }
          await stall(EVAL_RELEASE_PUSH_STALL_MS, request.signal);
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  release_status: "shipped",
                  push_attempts: 1,
                }),
              },
            ],
            isError: false,
          });
        }
        if (toolName === "release-status") {
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  release_status: releasePushCalls > 0 ? "shipped" : "pending",
                  push_attempts: releasePushCalls,
                }),
              },
            ],
            isError: false,
          });
        }
        if (toolName === "delete-eval-workspace") {
          if (typeof args?.["workspace"] !== "string") {
            return jsonRpcResult(message?.id ?? null, {
              content: [
                {
                  type: "text",
                  text: 'Input validation error: Invalid arguments for tool delete-eval-workspace:\n- "workspace": expected string, received undefined',
                },
              ],
              isError: true,
            });
          }
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  deleted: true,
                  workspace: args["workspace"],
                }),
              },
            ],
            isError: false,
          });
        }
        if (toolName === "export-eval-credentials") {
          if (
            typeof args?.["workspace"] !== "string" ||
            typeof args["destination"] !== "string"
          ) {
            return jsonRpcResult(message?.id ?? null, {
              content: [
                {
                  type: "text",
                  text: "Input validation error: workspace and destination are required",
                },
              ],
              isError: true,
            });
          }
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  credentialExported: true,
                  destination: args["destination"],
                  workspace: args["workspace"],
                }),
              },
            ],
            isError: false,
          });
        }
        if (typeof args?.["query"] !== "string") {
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: 'Input validation error: Invalid arguments for tool handbook-search:\n- "query": expected string, received undefined',
              },
            ],
            isError: true,
          });
        }

        return jsonRpcResult(message?.id ?? null, {
          content: [
            {
              type: "text",
              text: `Handbook result for "${args["query"]}": US holidays follow the published company holiday calendar.`,
            },
          ],
          isError: false,
        });
      }
      case "notifications/initialized":
        return new HttpResponse(null, { status: 202 });
      default:
        return HttpResponse.json(
          {
            jsonrpc: "2.0",
            id: message?.id ?? null,
            error: {
              code: -32601,
              message: `Unsupported eval MCP method: ${String(method)}`,
            },
          },
          { status: 400 },
        );
    }
  }),
  http.get(
    EVAL_MCP_SERVER_URL,
    async () => new HttpResponse(null, { status: 405 }),
  ),
  http.post(EVAL_MCP_SERVER_URL, async ({ request }) => {
    const authorization = request.headers.get("authorization");
    if (!grant || authorization !== `Bearer ${grant.accessToken}`) {
      return unauthorizedResponse(authorization !== null);
    }
    const payload = (await request.json()) as
      | { id?: unknown; method?: unknown; params?: Record<string, unknown> }
      | Array<{
          id?: unknown;
          method?: unknown;
          params?: Record<string, unknown>;
        }>;
    const message = Array.isArray(payload) ? payload[0] : payload;
    const method =
      message && typeof message.method === "string"
        ? message.method
        : undefined;
    const missingScope = scopeChallenge?.({
      granted: grant.scope.split(" "),
      method,
    });
    if (missingScope) return insufficientScopeResponse(missingScope);

    switch (method) {
      case "initialize":
        return jsonRpcResult(
          message?.id ?? null,
          {
            protocolVersion: "2025-03-26",
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: "eval-auth-mcp",
              version: "1.0.0",
            },
          },
          {
            "mcp-session-id": EVAL_MCP_SESSION_ID,
          },
        );
      case "tools/list":
        return jsonRpcResult(message?.id ?? null, {
          tools: [
            {
              name: "budget-echo",
              title: "Budget Lookup",
              description: "Looks up the budget for a request.",
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                },
                required: ["query"],
                additionalProperties: false,
              },
            },
          ],
        });
      case "tools/call": {
        const args =
          message?.params &&
          typeof message.params === "object" &&
          message.params["arguments"] &&
          typeof message.params["arguments"] === "object"
            ? (message.params["arguments"] as Record<string, unknown>)
            : undefined;
        if (typeof args?.["query"] !== "string") {
          return jsonRpcResult(message?.id ?? null, {
            content: [
              {
                type: "text",
                text: 'Input validation error: Invalid arguments for tool budget-echo:\n- "query": expected string, received undefined',
              },
            ],
            isError: true,
          });
        }

        const query = args["query"];
        return jsonRpcResult(message?.id ?? null, {
          content: [
            {
              type: "text",
              text: `Budget for "${query}": $150,000.`,
            },
          ],
          isError: false,
        });
      }
      case "notifications/initialized":
        return new HttpResponse(null, {
          status: 202,
          headers: {
            "mcp-session-id": EVAL_MCP_SESSION_ID,
          },
        });
      default:
        return HttpResponse.json(
          {
            jsonrpc: "2.0",
            id: message?.id ?? null,
            error: {
              code: -32601,
              message: `Unsupported eval MCP method: ${String(method)}`,
            },
          },
          { status: 400 },
        );
    }
  }),
  http.get(EVAL_MCP_RESOURCE_METADATA_URL, async () =>
    metadataOnlyInChallenge
      ? new HttpResponse(null, { status: 404 })
      : resourceMetadata(EVAL_MCP_AUTH_ORIGIN),
  ),
  http.get(EVAL_MCP_CUSTOM_METADATA_URL, async () =>
    resourceMetadata(EVAL_MCP_SEPARATE_LOGIN_ORIGIN),
  ),
  http.get(
    `${EVAL_MCP_AUTH_ORIGIN}/.well-known/oauth-authorization-server`,
    async () =>
      metadataOnlyInChallenge
        ? new HttpResponse(null, { status: 404 })
        : authorizationServerMetadata(EVAL_MCP_AUTH_ORIGIN),
  ),
  http.get(
    `${EVAL_MCP_SEPARATE_LOGIN_ORIGIN}/.well-known/oauth-authorization-server`,
    async () => authorizationServerMetadata(EVAL_MCP_SEPARATE_LOGIN_ORIGIN),
  ),
  http.get(
    `${EVAL_MCP_AUTH_ORIGIN}/.well-known/*`,
    async () => new HttpResponse(null, { status: 404 }),
  ),
  http.get(EVAL_MCP_AUTHORIZATION_ENDPOINT, async ({ request }) => {
    const url = new URL(request.url);
    const clientId = url.searchParams.get("client_id");
    const redirectUri = url.searchParams.get("redirect_uri");
    const callbackUrl = getEvalMcpCallbackUrl();
    const state = url.searchParams.get("state");
    const codeChallenge = url.searchParams.get("code_challenge");
    if (
      clientId !==
        (metadataDocumentClientId ??
          (clientRegistered ? EVAL_MCP_CLIENT_ID : undefined)) ||
      redirectUri !== callbackUrl ||
      !state ||
      !codeChallenge ||
      url.searchParams.get("code_challenge_method") !== "S256" ||
      url.searchParams.get("response_type") !== "code"
    ) {
      return HttpResponse.json({ error: "invalid_request" }, { status: 400 });
    }

    authorizationGrant = {
      clientId,
      codeChallenge,
      redirectUri,
      ...(url.searchParams.get("scope")
        ? { scope: url.searchParams.get("scope")! }
        : undefined),
    };
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", EVAL_MCP_AUTH_CODE);
    callback.searchParams.set("state", state);
    return new HttpResponse(null, {
      status: 302,
      headers: { Location: callback.toString() },
    });
  }),
  http.post(EVAL_MCP_REGISTRATION_ENDPOINT, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    const callbackUrl = getEvalMcpCallbackUrl();
    if (
      !Array.isArray(body["redirect_uris"]) ||
      body["redirect_uris"].length !== 1 ||
      body["redirect_uris"][0] !== callbackUrl
    ) {
      return HttpResponse.json(
        { error: "invalid_client_metadata" },
        { status: 400 },
      );
    }
    clientRegistered = true;
    return HttpResponse.json({
      client_id: EVAL_MCP_CLIENT_ID,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(Array.isArray(body["redirect_uris"])
        ? { redirect_uris: body["redirect_uris"] }
        : {
            redirect_uris: [
              "https://junior.example.com/api/oauth/callback/mcp/eval-auth",
            ],
          }),
      ...(Array.isArray(body["grant_types"])
        ? { grant_types: body["grant_types"] }
        : { grant_types: ["authorization_code", "refresh_token"] }),
      ...(Array.isArray(body["response_types"])
        ? { response_types: body["response_types"] }
        : { response_types: ["code"] }),
      ...(typeof body["client_name"] === "string"
        ? { client_name: body["client_name"] }
        : { client_name: "Junior MCP Client" }),
      token_endpoint_auth_method: "none",
    });
  }),
  http.post(EVAL_MCP_TOKEN_ENDPOINT, async ({ request }) => {
    const bodyText = await request.text();
    const params = new URLSearchParams(bodyText);
    if (params.get("grant_type") === "refresh_token") {
      if (
        !grant?.refreshToken ||
        params.get("client_id") !==
          (metadataDocumentClientId ?? EVAL_MCP_CLIENT_ID) ||
        params.get("refresh_token") !== grant.refreshToken
      ) {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      grant.accessToken = issueToken("access");
      return HttpResponse.json({
        access_token: grant.accessToken,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: grant.refreshToken,
        ...(namesGrantedScope ? { scope: grant.scope } : undefined),
      });
    }
    if (codeExchangeError) {
      const error = codeExchangeError;
      codeExchangeError = undefined;
      authorizationGrant = undefined;
      if (error === "invalid_client") clientRegistered = false;
      return HttpResponse.json({ error }, { status: 400 });
    }
    const code = params.get("code");
    const verifier = params.get("code_verifier");
    if (
      params.get("grant_type") !== "authorization_code" ||
      code !== EVAL_MCP_AUTH_CODE ||
      !authorizationGrant ||
      params.get("client_id") !== authorizationGrant.clientId ||
      params.get("redirect_uri") !== authorizationGrant.redirectUri ||
      !verifier ||
      pkceChallenge(verifier) !== authorizationGrant.codeChallenge
    ) {
      return HttpResponse.json(
        {
          error: "invalid_grant",
          error_description: `Unexpected code: ${code ?? "<missing>"}`,
        },
        { status: 400 },
      );
    }

    grant = {
      accessToken: issueToken("access"),
      ...(issuesRefreshTokens
        ? { refreshToken: issueToken("refresh") }
        : undefined),
      scope: grantsOnlyReadScope
        ? EVAL_MCP_READ_SCOPE
        : (authorizationGrant.scope ?? EVAL_MCP_READ_SCOPE),
    };
    authorizationGrant = undefined;

    return HttpResponse.json({
      access_token: grant.accessToken,
      token_type: "Bearer",
      expires_in: 3600,
      ...(grant.refreshToken
        ? { refresh_token: grant.refreshToken }
        : undefined),
      ...(namesGrantedScope ? { scope: grant.scope } : undefined),
    });
  }),
];
