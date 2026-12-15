import path from "node:path";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import {
  getMcpAuthSession,
  getMcpStoredOAuthCredentials,
  putMcpAuthSession,
  putMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
} from "@/chat/mcp/client";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import { persistThreadRuntimeState } from "@/chat/runtime/thread-state";
import { coerceThreadState } from "@/chat/state/thread";
import { GET } from "@/handlers/mcp-oauth-callback";
import {
  createWaitUntilCollector,
  type WaitUntilCollector,
} from "../../fixtures/wait-until";
import type { AppContext } from "@/app/context";
import { useAppContext } from "../../fixtures/app-context";
import { patchConfig } from "../../fixtures/config";
import { useSentryCapture } from "../../fixtures/sentry";
import { useDatabase } from "../../fixtures/sql";
import {
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_AUTH_PROVIDER as PROVIDER,
} from "../../msw/handlers/eval-mcp-auth";
import { mswServer } from "../../msw/server";

useDatabase();

const testApp = useAppContext({
  paths: {
    pluginRoots: [
      path.resolve(import.meta.dirname, "../../fixtures/plugins/eval-auth"),
    ],
  },
  env: { JUNIOR_BASE_URL: "https://junior.example.com" },
});
const sentry = useSentryCapture();

const SLACK_THREAD_ID = "slack:C123:1700000000.001";
const TOKEN_ENDPOINT = `${EVAL_MCP_AUTH_ORIGIN}/oauth/token`;

let waitUntil: WaitUntilCollector;

async function callback(
  query: string,
  app: AppContext = testApp(),
): Promise<Response> {
  return await GET(
    app,
    new Request(
      `https://junior.example.com/api/oauth/callback/mcp/${PROVIDER}?${query}`,
      { method: "GET" },
    ),
    PROVIDER,
    waitUntil.fn,
    { botName: testApp().config.bot.name },
  );
}

/** Record that the conversation waits on `authSessionId` from `actorId`. */
async function waitForSignIn(args: {
  conversationId: string;
  authSessionId: string;
  actorId?: string;
  sessionId?: string;
}): Promise<void> {
  const thread = coerceThreadState({});
  thread.processing.pendingAuth = {
    authSessionId: args.authSessionId,
    kind: "mcp",
    provider: PROVIDER,
    actorId: args.actorId ?? "U123",
    sessionId: args.sessionId ?? "turn-1",
    linkSentAtMs: 1,
  };
  await persistThreadRuntimeState(testApp(), args.conversationId, {
    conversation: thread,
  });
}

/** Store a Slack sign-in attempt that has not reached the provider. */
async function putSlackAuthSession(authSessionId: string): Promise<void> {
  await putMcpAuthSession(testApp(), {
    schemaVersion: 2,
    authSessionId,
    provider: PROVIDER,
    userId: "U123",
    conversationId: SLACK_THREAD_ID,
    sessionId: "turn-1",
    userMessage: "use MCP",
    channelId: "C123",
    threadTs: "1700000000.001",
    createdAtMs: 1,
    updatedAtMs: 1,
  });
}

/**
 * Start a sign-in like an agent run does, then approve it at the provider.
 * Returns the callback query that the provider redirects to.
 */
async function approveSignIn(session: {
  conversationId: string;
  userId?: string;
  destination?: Destination;
  source?: Source;
  channelId?: string;
  threadTs?: string;
}): Promise<{ state: string; query: string }> {
  const plugin = testApp().catalog.getDefinition(PROVIDER);
  if (!plugin) throw new Error(`Missing ${PROVIDER} fixture plugin`);
  const authProvider = await createMcpOAuthClientProvider(testApp(), {
    provider: PROVIDER,
    sessionId: "turn-1",
    userId: "U123",
    userMessage: "use MCP",
    ...session,
  });
  const client = new PluginMcpClient(testApp(), plugin, { authProvider });
  try {
    await expect(client.listTools()).rejects.toBeInstanceOf(
      McpAuthorizationRequiredError,
    );
  } finally {
    await client.close();
  }
  const authSession = await getMcpAuthSession(
    testApp(),
    authProvider.authSessionId,
  );
  const approval = await fetch(authSession?.authorizationUrl ?? "", {
    redirect: "manual",
  });
  const query = new URL(approval.headers.get("location") ?? "").searchParams;
  return { state: authProvider.authSessionId, query: query.toString() };
}

describe("mcp oauth callback handler", () => {
  beforeEach(() => {
    waitUntil = createWaitUntilCollector();
  });

  it("returns HTML 400 when the state parameter is missing", async () => {
    const response = await callback("code=abc");

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(await response.text()).toContain("Missing state parameter");
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("does not reflect provider error text in the HTML response", async () => {
    const response = await callback(
      "state=state-123&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E",
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("The provider returned an authorization error.");
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("clears stale DCR client and discovery state on provider error callbacks", async () => {
    await putSlackAuthSession("state-123");
    await waitForSignIn({
      conversationId: SLACK_THREAD_ID,
      authSessionId: "state-123",
    });
    await putMcpStoredOAuthCredentials(testApp(), "U123", PROVIDER, {
      clientInformation: { client_id: "stale-client" },
      discoveryState: { authorizationServerUrl: "https://old.example.com" },
      tokens: { access_token: "keep-me", token_type: "Bearer" },
    });

    const response = await callback("state=state-123&error=access_denied");

    expect(response.status).toBe(400);
    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", PROVIDER),
    ).toEqual({ tokens: { access_token: "keep-me", token_type: "Bearer" } });
    expect(await getMcpAuthSession(testApp(), "state-123")).toBeUndefined();
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("does not clear durable MCP credentials for a superseded provider-error session", async () => {
    const credentials = {
      clientInformation: { client_id: "live-client" },
      discoveryState: { authorizationServerUrl: "https://live.example.com" },
      tokens: { access_token: "live-token", token_type: "Bearer" },
    };
    await putSlackAuthSession("state-123");
    await waitForSignIn({
      conversationId: SLACK_THREAD_ID,
      authSessionId: "state-newer",
      sessionId: "turn-2",
    });
    await putMcpStoredOAuthCredentials(
      testApp(),
      "U123",
      PROVIDER,
      credentials,
    );

    const response = await callback("state=state-123&error=access_denied");

    expect(response.status).toBe(400);
    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", PROVIDER),
    ).toEqual(credentials);
    expect(await getMcpAuthSession(testApp(), "state-123")).toBeUndefined();
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("logs safe metadata for callback provider failures", async () => {
    const signIn = await approveSignIn({
      conversationId: SLACK_THREAD_ID,
      channelId: "C123",
      threadTs: "1700000000.001",
    });
    await waitForSignIn({
      conversationId: SLACK_THREAD_ID,
      authSessionId: signIn.state,
    });
    mswServer.use(
      http.post(TOKEN_ENDPOINT, () => new HttpResponse(null, { status: 502 })),
    );

    const response = await callback(signIn.query);

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain(
      `${testApp().config.bot.name} could not finish the authorization callback. Return to ${testApp().config.bot.name} and retry the original request.`,
    );
    expect(sentry.events).toHaveLength(1);
    expect(sentry.events[0]?.exception?.values?.[0]?.type).toBe(
      "McpProviderError",
    );
    expect(sentry.events[0]?.extra).toEqual(
      expect.objectContaining({
        "app.credential.provider": PROVIDER,
        "app.mcp.error.phase": "oauth_callback",
        "http.response.status_code": 502,
        "server.address": "eval-auth.example.test",
      }),
    );
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("expires callbacks that do not match the current pending attempt", async () => {
    await putSlackAuthSession("state-123");
    await waitForSignIn({
      conversationId: SLACK_THREAD_ID,
      authSessionId: "newer-state",
    });

    const response = await callback("code=auth-code&state=state-123");

    expect(response.status).toBe(400);
    expect(await response.text()).toContain(
      "This authorization link is no longer active.",
    );
    expect(await getMcpAuthSession(testApp(), "state-123")).toBeUndefined();
  });

  it("saves the credential when the request no longer waits for it", async () => {
    const signIn = await approveSignIn({
      conversationId: SLACK_THREAD_ID,
      channelId: "C123",
      threadTs: "1700000000.001",
    });

    const response = await callback(signIn.query);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      "The request that asked for it no longer waits",
    );
    expect(
      (await getMcpStoredOAuthCredentials(testApp(), "U123", PROVIDER))?.tokens,
    ).toMatchObject({ token_type: "Bearer" });
  });

  it("rechecks the exact attempt inside shared credential mutations", async () => {
    const signIn = await approveSignIn({
      conversationId: SLACK_THREAD_ID,
      channelId: "C123",
      threadTs: "1700000000.001",
    });
    await waitForSignIn({
      conversationId: SLACK_THREAD_ID,
      authSessionId: signIn.state,
    });
    // A newer sign-in replaces this one while the provider issues its token.
    // The resolver returns nothing, so the provider still answers.
    mswServer.use(
      http.post(TOKEN_ENDPOINT, async () => {
        await waitForSignIn({
          conversationId: SLACK_THREAD_ID,
          authSessionId: "newer-state",
        });
      }),
    );

    const response = await callback(signIn.query);

    expect(response.status).toBe(400);
    expect(
      (await getMcpStoredOAuthCredentials(testApp(), "U123", PROVIDER))?.tokens,
    ).toBeUndefined();
    expect(await getMcpAuthSession(testApp(), signIn.state)).toBeUndefined();
  });

  it("returns local close guidance after successful local MCP authorization", async () => {
    const threadId = "local:cli:thread";
    const signIn = await approveSignIn({
      conversationId: threadId,
      destination: { platform: "local", conversationId: threadId },
    });
    await waitForSignIn({
      conversationId: threadId,
      authSessionId: signIn.state,
    });

    const response = await callback(signIn.query);

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Your MCP access is connected");
    expect(body).toContain("in the local client");
    expect(body).toContain(
      `You can close this tab and return to ${testApp().config.bot.name}.`,
    );
    expect(body).not.toContain("You can close this tab and return to Slack.");
    expect(waitUntil.pendingCount()).toBe(0);
  });

  it("keeps web success copy when destination is local", async () => {
    const threadId = "local:web:alice";
    const signIn = await approveSignIn({
      conversationId: threadId,
      userId: "dashboard:alice",
      destination: { platform: "local", conversationId: threadId },
      source: { kind: "web", conversationId: threadId, visibility: "private" },
    });
    await waitForSignIn({
      conversationId: threadId,
      authSessionId: signIn.state,
      actorId: "dashboard:alice",
    });

    const response = await callback(
      signIn.query,
      patchConfig(testApp(), {
        dashboard: { baseURL: "https://junior.example.com" },
      }),
    );
    await waitUntil.flush();

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Your MCP access is connected");
    expect(body).not.toContain("in the local client");
    expect(body).toContain(
      'href="https://junior.example.com/conversations/local%3Aweb%3Aalice"',
    );
    expect(body).not.toContain("You can close this tab");
  });
});
