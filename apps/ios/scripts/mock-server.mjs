import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { crc32, deflateSync } from "node:zlib";
import { AVATAR_PREFIX } from "./mock-mcp-thread.mjs";
import { createMockMcpTools } from "./mock-mcp-tools.mjs";

process.env["DATABASE_URL"] ??= "postgres://localhost/junior-ios-mock";
process.env["JUNIOR_ENCRYPTION_KEYS"] ??=
  "ios:Wywm9DZHe0QkHOXon30I5fklwG0gdqLAzMViptFlvtI";

const port = Number(process.env["PORT"] ?? 4317);
const { createDashboardApp } =
  await import("../../../packages/junior-dashboard/dist/app.js");
const { initSentry } =
  await import("../../../packages/junior-dashboard/node_modules/@sentry/junior/dist/instrumentation.js");
initSentry();
const { createApp } =
  await import("../../../packages/junior-dashboard/node_modules/@sentry/junior/dist/app.js");
const { context } = await createApp({ allowedDomains: ["example.com"] });
const app = createDashboardApp({
  agentName: "Junior",
  app: context,
  allowedDomains: ["example.com"],
  auth: {
    async getSession() {
      return {
        user: {
          email: "dev@example.com",
          emailVerified: true,
          name: "Dashboard User",
        },
      };
    },
    async handler() {
      return Response.json({ ok: true });
    },
    async signInWithGoogle() {
      return Response.redirect("https://accounts.google.com", 302);
    },
  },
  mockThreads: true,
});

const baseURL = `http://127.0.0.1:${port}`;

const API_PATH = "/api";
const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/api";
const AUTHORIZATION_SERVER_METADATA_PATH =
  "/.well-known/oauth-authorization-server/api/oauth";
const AUTHORIZE_PATH = "/api/oauth/authorize";
const TOKEN_PATH = "/api/oauth/token";
const urls = {
  authorize: `${baseURL}${AUTHORIZE_PATH}`,
  issuer: `${baseURL}/api/oauth`,
  resource: `${baseURL}${API_PATH}`,
  resourceMetadata: `${baseURL}${RESOURCE_METADATA_PATH}`,
  token: `${baseURL}${TOKEN_PATH}`,
};
const API_SCOPE = "api";

const FIXED_ACCESS_TOKEN = "mock-access-token";
const CODE_TTL_MS = 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const GRANT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_REUSE_GRACE_MS = 60 * 1000;
const ACCESS_TOKEN_PREFIX = "jr_api_at_";
const REFRESH_TOKEN_PREFIX = "jr_api_rt_";
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const STATE_MAX_LENGTH = 1_000;
const TOKEN_HEADERS = { "cache-control": "no-store", pragma: "no-cache" };

const codes = new Map();
const grants = new Map();
const accessTokens = new Map();
const refreshTokens = new Map();

const config = await (
  await app.fetch(new Request(`${baseURL}/api/config`))
).json();
const serverVersion = config.version ?? "mock";
const tools = new Map(
  createMockMcpTools({ app, origin: baseURL }).tools.map((tool) => [
    tool.name,
    tool,
  ]),
);

function protectedResourceMetadata() {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [API_SCOPE],
  };
}

function authorizationServerMetadata() {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    scopes_supported: [API_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}

function isApiScope(value) {
  const names = value.split(" ").filter(Boolean);
  return names.length > 0 && names.every((name) => name === API_SCOPE);
}

function isAllowedRedirect(value) {
  if (value === "junior-ios://oauth/callback") return true;
  const url = URL.parse(value);
  return (
    url !== null &&
    !value.includes("#") &&
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost")
  );
}

function invalidClientPage(message) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>This app cannot connect</title><h1>This app cannot connect</h1><p>${message}</p>`,
    {
      status: 400,
      headers: {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      },
    },
  );
}

function authorizationRedirect(redirectUri, params, state) {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  if (state !== undefined) url.searchParams.set("state", state);
  url.searchParams.set("iss", urls.issuer);
  return new Response(null, {
    status: 303,
    headers: { "cache-control": "no-store", location: url.toString() },
  });
}

function handleAuthorize(request) {
  const params = new URL(request.url).searchParams;
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!clientId) {
    return invalidClientPage(
      "The client ID is not a valid client metadata document URL.",
    );
  }
  if (!isAllowedRedirect(redirectUri)) {
    return invalidClientPage(
      "The redirect URI is not registered by this client.",
    );
  }
  const state = params.get("state") ?? undefined;
  const fail = (error, description) =>
    authorizationRedirect(
      redirectUri,
      { error, error_description: description },
      state,
    );
  if (params.get("response_type") !== "code") {
    return fail("unsupported_response_type", "Use response_type=code.");
  }
  const codeChallenge = params.get("code_challenge") ?? "";
  if (
    params.get("code_challenge_method") !== "S256" ||
    !CODE_CHALLENGE_PATTERN.test(codeChallenge)
  ) {
    return fail("invalid_request", "PKCE with S256 is required.");
  }
  if (state !== undefined && state.length > STATE_MAX_LENGTH) {
    return fail("invalid_request", "The state parameter is too long.");
  }
  if (!isApiScope(params.get("scope")?.trim() || API_SCOPE)) {
    return fail("invalid_scope", `Use only this scope: ${API_SCOPE}.`);
  }
  if (params.get("resource") !== urls.resource) {
    return fail("invalid_target", `The resource must be ${urls.resource}.`);
  }
  const code = randomBytes(32).toString("base64url");
  codes.set(code, {
    clientId,
    codeChallenge,
    expiresAtMs: Date.now() + CODE_TTL_MS,
    grantId: randomUUID(),
    redirectUri,
    resource: urls.resource,
    scope: API_SCOPE,
    used: false,
  });
  return authorizationRedirect(redirectUri, { code }, state);
}

function tokenError(error, description, status = 400) {
  return Response.json(
    { error, error_description: description },
    { status, headers: TOKEN_HEADERS },
  );
}

function readGrant(grantId) {
  const grant = grants.get(grantId);
  return grant && !grant.revoked && grant.expiresAtMs > Date.now()
    ? grant
    : undefined;
}

function issueTokens(grantId, grant) {
  const grantTtlMs = grant.expiresAtMs - Date.now();
  if (grantTtlMs <= 0) {
    return tokenError("invalid_grant", "The grant has expired.");
  }
  const accessTtlMs = Math.min(ACCESS_TOKEN_TTL_MS, grantTtlMs);
  const accessToken = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const refreshToken = `${REFRESH_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  grants.set(grantId, grant);
  accessTokens.set(accessToken, {
    expiresAtMs: Date.now() + accessTtlMs,
    grantId,
  });
  refreshTokens.set(refreshToken, { grantId, usedAtMs: undefined });
  return Response.json(
    {
      access_token: accessToken,
      expires_in: Math.floor(accessTtlMs / 1000),
      refresh_token: refreshToken,
      scope: grant.scope,
      token_type: "Bearer",
    },
    { headers: TOKEN_HEADERS },
  );
}

function verifierMatches(verifier, challenge) {
  return (
    CODE_VERIFIER_PATTERN.test(verifier) &&
    createHash("sha256").update(verifier).digest("base64url") === challenge
  );
}

function revokeGrant(grantId) {
  const grant = grants.get(grantId);
  grants.set(grantId, { ...grant, revoked: true });
}

function exchangeCode(form, clientId) {
  const code = form.get("code");
  const codeVerifier = form.get("code_verifier");
  const redirectUri = form.get("redirect_uri");
  if (!code || !codeVerifier || !redirectUri) {
    return tokenError(
      "invalid_request",
      "The code, code_verifier, and redirect_uri are required.",
    );
  }
  const record = codes.get(code);
  const resource = form.get("resource");
  if (
    !record ||
    record.expiresAtMs <= Date.now() ||
    record.clientId !== clientId ||
    record.redirectUri !== redirectUri ||
    (resource !== null && resource !== record.resource) ||
    !verifierMatches(codeVerifier, record.codeChallenge)
  ) {
    return tokenError("invalid_grant", "The authorization code is not valid.");
  }
  if (record.used) {
    revokeGrant(record.grantId);
    return tokenError(
      "invalid_grant",
      "The authorization code was already used.",
    );
  }
  record.used = true;
  return issueTokens(record.grantId, {
    clientId: record.clientId,
    expiresAtMs: Date.now() + GRANT_MAX_AGE_MS,
    resource: record.resource,
    revoked: false,
    scope: record.scope,
  });
}

function refresh(form, clientId) {
  const refreshToken = form.get("refresh_token");
  if (!refreshToken) {
    return tokenError("invalid_request", "The refresh_token is required.");
  }
  const invalid = () =>
    tokenError("invalid_grant", "The refresh token is not valid.");
  if (!refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) return invalid();
  const token = refreshTokens.get(refreshToken);
  const grant = token ? readGrant(token.grantId) : undefined;
  const resource = form.get("resource");
  if (
    !token ||
    !grant ||
    grant.clientId !== clientId ||
    (resource !== null && resource !== grant.resource)
  ) {
    return invalid();
  }
  const scope = form.get("scope");
  if (scope !== null && !isApiScope(scope)) {
    return tokenError(
      "invalid_scope",
      `Refresh keeps the granted scope: ${grant.scope}.`,
    );
  }
  if (token.usedAtMs !== undefined) {
    if (Date.now() - token.usedAtMs < REFRESH_REUSE_GRACE_MS) {
      return tokenError(
        "invalid_grant",
        "The refresh token was already rotated.",
      );
    }
    revokeGrant(token.grantId);
    return tokenError("invalid_grant", "The refresh token was already used.");
  }
  token.usedAtMs = Date.now();
  return issueTokens(token.grantId, grant);
}

async function handleToken(request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    return tokenError("invalid_request", "Send a form-encoded body.");
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > 8 * 1024) {
    return tokenError("invalid_request", "The request body is too large.", 413);
  }
  const form = new URLSearchParams(text);
  const clientId = form.get("client_id");
  if (!clientId) {
    return tokenError("invalid_request", "The client_id is required.");
  }
  switch (form.get("grant_type")) {
    case "authorization_code":
      return exchangeCode(form, clientId);
    case "refresh_token":
      return refresh(form, clientId);
    default:
      return tokenError(
        "unsupported_grant_type",
        "Use authorization_code or refresh_token.",
      );
  }
}

function authenticate(token) {
  if (token === FIXED_ACCESS_TOKEN) return true;
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return false;
  const record = accessTokens.get(token);
  if (!record || record.expiresAtMs <= Date.now()) return false;
  const grant = readGrant(record.grantId);
  return grant !== undefined && grant.resource === urls.resource;
}

function typeName(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function quoteOptions(options) {
  return options.map((option) => `"${option}"`).join("|");
}

function argumentIssue(field, value) {
  if (field.enum) {
    return field.enum.includes(value)
      ? undefined
      : `Invalid option: expected one of ${quoteOptions(field.enum)}`;
  }
  if (field.type === "array") {
    if (!Array.isArray(value)) {
      return `Invalid input: expected array, received ${typeName(value)}`;
    }
    if (field.min !== undefined && value.length < field.min) {
      return `Too small: expected array to have >=${field.min} items`;
    }
    if (field.max !== undefined && value.length > field.max) {
      return `Too big: expected array to have <=${field.max} items`;
    }
    return undefined;
  }
  const expected = field.type === "integer" ? "number" : field.type;
  if (typeof value !== expected) {
    return `Invalid input: expected ${expected}, received ${typeName(value)}`;
  }
  if (field.type === "integer") {
    if (!Number.isInteger(value)) {
      return "Invalid input: expected int, received number";
    }
    if (field.min !== undefined && value < field.min) {
      return `Too small: expected number to be >=${field.min}`;
    }
    if (field.max !== undefined && value > field.max) {
      return `Too big: expected number to be <=${field.max}`;
    }
  }
  if (field.type !== "string") return undefined;
  if (field.min !== undefined && value.length < field.min) {
    return `Too small: expected string to have >=${field.min} characters`;
  }
  if (field.max !== undefined && value.length > field.max) {
    return `Too big: expected string to have <=${field.max} characters`;
  }
  if (
    field.datetime &&
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(value)
  ) {
    return "Invalid ISO datetime";
  }
  if (field.pattern && !field.pattern.test(value)) return field.patternMessage;
  return undefined;
}

function parseArguments(fields, args) {
  const values = {};
  const issues = [];
  for (const [name, field] of Object.entries(fields)) {
    const raw = args[name];
    if (raw === undefined) {
      if (field.default !== undefined) values[name] = field.default;
      else if (!field.optional) {
        issues.push(
          field.enum
            ? `Invalid option: expected one of ${quoteOptions(field.enum)} at ${name}`
            : `Invalid input: expected ${field.type === "integer" ? "number" : field.type}, received undefined at ${name}`,
        );
      }
      continue;
    }
    const value = field.trim && typeof raw === "string" ? raw.trim() : raw;
    const issue = argumentIssue(field, value);
    if (issue) issues.push(`${issue} at ${name}`);
    else values[name] = value;
  }
  return { issues, values };
}

const REST_ROUTES = [
  ["GET", "/api/threads", "searchThreads"],
  ["POST", "/api/threads", "createThread"],
  ["POST", "/api/threads/archive", "archiveThreads"],
  ["PATCH", "/api/threads/:threadId", "updateThread"],
  ["GET", "/api/threads/:threadId/state", "getThread"],
  ["GET", "/api/threads/:threadId/messages", "listThreadMessages"],
  ["POST", "/api/threads/:threadId/messages", "sendMessage"],
  ["PUT", "/api/threads/:threadId/read-position", "markThreadRead"],
  ["POST", "/api/threads/:threadId/stop", "stopThread"],
  ["DELETE", "/api/threads/:threadId/queued-messages", "cancelQueuedMessages"],
  ["PATCH", "/api/threads/:threadId/pin", "pinThread"],
  ["DELETE", "/api/threads/:threadId/participants/me", "leaveThread"],
  ["POST", "/api/attachment-uploads", "createAttachmentUpload"],
  ["GET", "/api/inbox-items", "searchInboxItems"],
  ["GET", "/api/inbox-items/:id", "getInboxItem", ({ item }) => item],
  ["GET", "/api/automations", "searchAutomations"],
  [
    "GET",
    "/api/automations/:id",
    "getAutomation",
    ({ automation }) => automation,
  ],
  [
    "GET",
    "/api/automations/:id/executions",
    "getAutomation",
    ({ runs }) => ({ executions: runs }),
  ],
].map(([method, path, tool, respond]) => ({
  method,
  segments: path.split("/"),
  tool,
  respond: respond ?? ((result) => result),
}));

const INBOX_ITEM_ACTIONS_PATH = /^\/api\/inbox-items\/[^/]+\/actions$/;

function matchRoute(method, pathname) {
  const segments = pathname.split("/");
  for (const route of REST_ROUTES) {
    if (route.method !== method || route.segments.length !== segments.length) {
      continue;
    }
    const params = {};
    const matches = route.segments.every((expected, index) => {
      if (!expected.startsWith(":")) return expected === segments[index];
      params[expected.slice(1)] = decodeURIComponent(segments[index]);
      return true;
    });
    if (matches) return { route, params };
  }
  return undefined;
}

function queryValue(field, value) {
  if (field?.type === "integer" && /^-?\d+$/.test(value)) return Number(value);
  if (field?.type === "boolean" && (value === "true" || value === "false")) {
    return value === "true";
  }
  return value;
}

async function requestArguments(request, tool) {
  if (request.method === "GET") {
    const args = {};
    for (const [name, value] of new URL(request.url).searchParams) {
      args[name] = queryValue(tool.input[name], value);
    }
    return args;
  }
  const text = await request.text();
  return text ? JSON.parse(text) : {};
}

function restJson(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "x-junior-version": serverVersion },
  });
}

async function runTool(name, args) {
  const tool = tools.get(name);
  const { issues, values } = parseArguments(tool.input, args);
  if (issues.length > 0) throw new Error(issues.join("\n"));
  return JSON.parse(JSON.stringify(await tool.run(values)));
}

async function countWaitingItems() {
  const { items } = await runTool("searchInboxItems", { limit: 100 });
  return items.filter((item) => item.needsViewer).length;
}

async function handleRest(request, route, params) {
  const tool = tools.get(route.tool);
  try {
    const args = {
      ...(await requestArguments(request, tool)),
      ...params,
    };
    return restJson(route.respond(await runTool(route.tool, args)));
  } catch (error) {
    return restJson(
      { error: error instanceof Error ? error.message : String(error) },
      400,
    );
  }
}

function unauthorized(sentToken) {
  const error = sentToken ? 'error="invalid_token", ' : "";
  return new Response(null, {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": `Bearer ${error}resource_metadata="${urls.resourceMetadata}", scope="${API_SCOPE}"`,
    },
  });
}

function mockPhotoPng() {
  const size = 64;
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 3);
    for (let x = 0; x < size; x += 1) {
      const t = y / (size - 1);
      rows.set([37 + 87 * t, 99 - 41 * t, 235 + 2 * t], row + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const MOCK_PHOTO = mockPhotoPng();

function bearerToken(request) {
  return request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
}

async function handleApi(request, pathname) {
  const token = bearerToken(request);
  if (!authenticate(token)) return unauthorized(true);
  if (pathname.startsWith(AVATAR_PREFIX) && request.method === "GET") {
    return new Response(MOCK_PHOTO, {
      headers: {
        "cache-control": "private, max-age=31536000, immutable",
        "content-type": "image/png",
      },
    });
  }
  if (pathname === "/api/people/me" && request.method === "GET") {
    return restJson({ email: "dev@example.com", name: "Dashboard User" });
  }
  if (pathname === "/api/inbox-items/count" && request.method === "GET") {
    return restJson({ needsViewer: await countWaitingItems() });
  }
  if (INBOX_ITEM_ACTIONS_PATH.test(pathname) && request.method === "POST") {
    return await app.fetch(
      new Request(request.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await request.text(),
      }),
    );
  }
  const match = matchRoute(request.method, pathname);
  return match
    ? await handleRest(request, match.route, match.params)
    : restJson({ error: "Not found." }, 404);
}

function route(request) {
  const { pathname } = new URL(request.url);
  const notFound = () => new Response("404 Not Found", { status: 404 });
  switch (pathname) {
    case RESOURCE_METADATA_PATH:
      return request.method === "GET"
        ? Response.json(protectedResourceMetadata())
        : notFound();
    case AUTHORIZATION_SERVER_METADATA_PATH:
      return request.method === "GET"
        ? Response.json(authorizationServerMetadata())
        : notFound();
    case AUTHORIZE_PATH:
      return request.method === "GET" ? handleAuthorize(request) : notFound();
    case TOKEN_PATH:
      return request.method === "POST" ? handleToken(request) : notFound();
    default:
      return bearerToken(request) !== undefined && pathname.startsWith("/api/")
        ? handleApi(request, pathname)
        : undefined;
  }
}

createServer((req, res) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const v of value) headers.append(name, v);
    } else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(new URL(req.url ?? "/", baseURL), {
    method: req.method,
    headers,
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? "half" : undefined,
  });
  void Promise.resolve(route(request) ?? app.fetch(request))
    .then(async (response) => {
      res.statusCode = response.status;
      for (const [name, value] of response.headers) res.setHeader(name, value);
      res.end(Buffer.from(await response.arrayBuffer()));
    })
    .catch((error) => {
      res.statusCode = 500;
      res.end(error instanceof Error ? error.stack : String(error));
    });
}).listen(port, "127.0.0.1", () => {
  console.log(`Junior mock dashboard and REST API on ${baseURL}`);
});
