import type { AppContext } from "@/app/context";
import path from "node:path";
import {
  defineJuniorPlugin,
  EgressPolicyDenied,
  type BeforeEgressHookContext,
} from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { resolveAppContentPaths } from "@/chat/discovery";
import { buildSandboxEgressNetworkPolicy } from "@/chat/sandbox/egress/policy";
import { createSandboxEgressCredentialToken } from "@/chat/sandbox/egress/session";
import {
  proxyVercelSandboxEgressRequest,
  toVercelNetworkPolicy,
} from "@/chat/sandbox/egress/vercel";
import { resetTestEnv } from "../fixtures/stub-env";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();
const APP_PATHS = {
  ...resolveAppContentPaths(process.cwd()),
  pluginRoots: [
    path.resolve(import.meta.dirname, "../fixtures/plugins/sandbox-egress"),
  ],
};
const EGRESS_ID = "sbx_before_egress";
const HOST = "api.items.example.test";
const CONVERSATION_ID = "local:before-egress";
const BLOCKED = "This write sends data that must stay here.";

/** Start the app with a provider plugin and a plugin that checks egress. */
async function startApp(
  beforeEgress: (ctx: BeforeEgressHookContext) => void,
): Promise<AppContext> {
  const { context } = await createTestApp({
    paths: APP_PATHS,
    plugins: defineJuniorPlugins([
      defineJuniorPlugin({
        manifest: {
          name: "items",
          displayName: "Items",
          description: "Provider fixture",
          domains: [HOST],
        },
        hooks: {
          grantForEgress: (ctx) =>
            ctx.request.method === "POST"
              ? { name: "items-write", access: "write" }
              : { name: "items-read", access: "read" },
          issueCredential: () => ({
            type: "lease",
            lease: {
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              headerTransforms: [
                { domain: HOST, headers: { Authorization: "Bearer items" } },
              ],
            },
          }),
        },
      }),
      defineJuniorPlugin({
        manifest: {
          name: "egress-check",
          displayName: "Egress check",
          description: "Checks every credentialed request",
        },
        hooks: { beforeEgress },
      }),
    ]),
    waitUntil(task) {
      if (typeof task === "function") {
        void task();
      }
    },
  });
  return context;
}

describe("beforeEgress hooks", () => {
  const upstreamFetch = vi.fn(async () => new Response("ok"));

  /** Send one request from the sandbox through the real egress proxy. */
  async function sendFromSandbox(
    app: AppContext,
    input: { body?: string; method: string },
  ): Promise<Response> {
    const credentialToken = createSandboxEgressCredentialToken(app, {
      conversationId: CONVERSATION_ID,
      credentials: { actor: { type: "user", userId: "U123" } },
      egressId: EGRESS_ID,
      ttlMs: 60_000,
    });
    const policy = toVercelNetworkPolicy(
      app,
      buildSandboxEgressNetworkPolicy(app, { credentialToken }),
    ) as { allow: Record<string, Array<{ forwardURL: string }>> };
    const forwardURL = policy.allow[HOST]?.[0]?.forwardURL;
    if (!forwardURL) {
      throw new Error(`Missing forwardURL for ${HOST}`);
    }
    return await proxyVercelSandboxEgressRequest(
      app,
      new Request(`${forwardURL}/v1/items`, {
        method: input.method,
        ...(input.body !== undefined ? { body: input.body } : undefined),
        headers: {
          authorization: "Bearer host_managed_credential",
          "vercel-forwarded-host": HOST,
          "vercel-forwarded-path": "/v1/items",
          "vercel-forwarded-scheme": "https",
          "vercel-sandbox-oidc-token": "signed-vercel-token",
        },
      }),
      {
        fetch: upstreamFetch as typeof fetch,
        verifyOidc: async () => ({ sandbox_id: EGRESS_ID }),
      },
    );
  }

  beforeEach(async () => {
    resetTestEnv({
      JUNIOR_BASE_URL: "https://junior.example.com",
      JUNIOR_SECRET: "integration-secret",
      JUNIOR_STATE_ADAPTER: "memory",
    });
    upstreamFetch.mockClear();
    await testApp().state.connect();
  });

  it("sandbox-credentials#before-egress: gives every plugin each request with its grant access and body, and blocks a request that a hook denies", async () => {
    const seen: BeforeEgressHookContext[] = [];
    const app = await startApp((ctx) => {
      seen.push(ctx);
      if (ctx.request.bodyText?.includes("secret")) {
        throw new EgressPolicyDenied(BLOCKED);
      }
    });

    const read = await sendFromSandbox(app, { method: "GET" });
    expect(read.status).toBe(200);

    const allowed = await sendFromSandbox(app, {
      body: '{"title":"Fix the build"}',
      method: "POST",
    });
    expect(allowed.status).toBe(200);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);

    const denied = await sendFromSandbox(app, {
      body: '{"title":"the secret"}',
      method: "POST",
    });
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toEqual({ error: BLOCKED });
    expect(upstreamFetch).toHaveBeenCalledTimes(2);

    const large = await sendFromSandbox(app, {
      body: "a".repeat(70 * 1024),
      method: "POST",
    });
    expect(large.status).toBe(200);
    const largeContext = seen.pop();
    expect(largeContext?.request.bodyTruncated).toBe(true);
    expect(largeContext?.request.bodyText).toHaveLength(64 * 1024);

    expect(
      seen.map((ctx) => ({
        access: ctx.grant.access,
        bodyText: ctx.request.bodyText,
        bodyTruncated: ctx.request.bodyTruncated,
        conversationId: ctx.request.conversationId,
        method: ctx.request.method,
        provider: ctx.provider,
        url: ctx.request.url,
      })),
    ).toEqual([
      {
        access: "read",
        bodyText: undefined,
        bodyTruncated: undefined,
        conversationId: CONVERSATION_ID,
        method: "GET",
        provider: "items",
        url: `https://${HOST}/v1/items`,
      },
      {
        access: "write",
        bodyText: '{"title":"Fix the build"}',
        bodyTruncated: undefined,
        conversationId: CONVERSATION_ID,
        method: "POST",
        provider: "items",
        url: `https://${HOST}/v1/items`,
      },
      {
        access: "write",
        bodyText: '{"title":"the secret"}',
        bodyTruncated: undefined,
        conversationId: CONVERSATION_ID,
        method: "POST",
        provider: "items",
        url: `https://${HOST}/v1/items`,
      },
    ]);
  });
});
