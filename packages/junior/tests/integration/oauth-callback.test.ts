import { request as httpRequest } from "node:http";
import { createEngineContext } from "@/turn-steps/engine-context";
import path from "node:path";
import type { AppContext } from "@/app/context-types";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as capabilitiesFactoryModule from "@/chat/capabilities/factory";
import * as oauthCallbackModule from "@/handlers/oauth-callback";
import { startLocalOAuthCallbackServer } from "@/chat/local/oauth-callback-server";
import { createLocalOAuthState } from "@/chat/local/oauth-relay";
import { createTestAppContext } from "../fixtures/app-context";
import { createLocalSource } from "@sentry/junior-plugin-api";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import {
  testWaitUntil,
  waitUntilCallbacks,
} from "../fixtures/oauth-callback-after-harness";
import { signInBrowserCookie } from "../fixtures/oauth-gateway";
import { EVAL_OAUTH_TOKEN_ENDPOINT } from "../msw/handlers/eval-oauth";
import { mswServer } from "../msw/server";
import { resetTestEnv } from "../fixtures/stub-env";
const EVAL_OAUTH_PLUGIN_ROOT = path.resolve(
  import.meta.dirname,
  "../fixtures/plugins/eval-oauth",
);

describe("oauth callback integration", () => {
  let app: AppContext;

  beforeEach(async () => {
    resetSlackApiMockState();
    resetTestEnv({
      JUNIOR_STATE_ADAPTER: "memory",
      JUNIOR_BASE_URL: "https://junior.example.com",
      JUNIOR_SECRET: "test-local-oauth-secret",
    });
    app = createTestAppContext({
      paths: { pluginRoots: [EVAL_OAUTH_PLUGIN_ROOT] },
    });
    await app.state.connect();
  }, 45_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
  }, 45_000);

  it("publishes the App Home of the Slack person after the callback", async () => {
    await app.state.set("oauth-state:eval-oauth-state", {
      userId: "U123",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      provider: "eval-oauth",
    });

    waitUntilCallbacks.length = 0;
    const response = await oauthCallbackModule.GET(
      app,
      new Request(
        "https://junior.example.com/api/oauth/callback/eval-oauth?state=eval-oauth-state&code=eval-oauth-code",
        {
          headers: {
            cookie: await signInBrowserCookie(app, "eval-oauth-state"),
          },
        },
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: app.config.bot.name,
        callback: "gateway",
        catalog: app.catalog,
        engineCtx: createEngineContext(app),
      },
    );
    for (const callback of waitUntilCallbacks.splice(0)) {
      await callback();
    }

    expect(response.status).toBe(200);
    await expect(
      capabilitiesFactoryModule
        .createUserTokenStore(app)
        .get("U123", "eval-oauth"),
    ).resolves.toEqual(
      expect.objectContaining({ accessToken: "eval-oauth-access-token" }),
    );
    expect(getCapturedSlackApiCalls("views.publish")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          user_id: "U123",
          view: expect.objectContaining({
            type: "home",
          }),
        }),
      }),
    ]);
  }, 20_000);

  it("stores and syncs local credentials through the real loopback callback", async () => {
    let syncedCredential: unknown;
    mswServer.use(
      http.post(
        "http://127.0.0.1:3000/api/internal/local-oauth-credentials",
        async ({ request }) => {
          syncedCredential = await request.json();
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    const threadId = "local:oauth:loopback";
    const callback = await startLocalOAuthCallbackServer(app, {
      engineCtx: createEngineContext(app),
    });

    try {
      const state = await createLocalOAuthState(app, callback.port);
      const authorizationUrl = `https://example.com/authorize?state=${encodeURIComponent(state)}`;
      await app.state.set(`oauth-state:${state}`, {
        userId: "local-cli",
        actor: { platform: "local", userId: "local-cli" },
        provider: "eval-oauth",
        destination: {
          platform: "local",
          threadId,
        },
        source: createLocalSource(threadId),
        scope: "read",
      });
      callback.beginAuthorization(authorizationUrl);
      const response = await fetch(
        `http://127.0.0.1:${callback.port}/api/oauth/callback/eval-oauth?state=${encodeURIComponent(state)}&code=eval-oauth-code&jr_local_relay=complete`,
      );

      expect(response.status).toBe(200);
      await expect(callback.waitForAuthorization()).resolves.toBeUndefined();
      expect(getCapturedSlackApiCalls("views.publish")).toEqual([]);
      await expect(
        capabilitiesFactoryModule
          .createUserTokenStore(app)
          .get("local-cli", "eval-oauth"),
      ).resolves.toEqual(
        expect.objectContaining({ accessToken: "eval-oauth-access-token" }),
      );
      expect(syncedCredential).toEqual({
        createdAtMs: expect.any(Number),
        provider: "eval-oauth",
        tokens: expect.objectContaining({
          accessToken: "eval-oauth-access-token",
        }),
      });
    } finally {
      await callback.close();
    }
  }, 20_000);
  describe("local loopback callback server", () => {
    let callback:
      | Awaited<ReturnType<typeof startLocalOAuthCallbackServer>>
      | undefined;
    let syncedCredentials: number;

    beforeEach(async () => {
      syncedCredentials = 0;
      mswServer.use(
        http.post(
          "http://127.0.0.1:3000/api/internal/local-oauth-credentials",
          () => {
            syncedCredentials += 1;
            return new HttpResponse(null, { status: 204 });
          },
        ),
      );
      callback = await startLocalOAuthCallbackServer(app, {
        engineCtx: createEngineContext(app),
      });
    });

    afterEach(async () => {
      await callback?.close();
      callback = undefined;
      vi.restoreAllMocks();
    });

    async function beginAuthorization(): Promise<string> {
      const state = await createLocalOAuthState(app, callback!.port);
      const threadId = "local:oauth:loopback";
      await app.state.set(`oauth-state:${state}`, {
        userId: "local-cli",
        actor: { platform: "local", userId: "local-cli" },
        provider: "eval-oauth",
        destination: { platform: "local", threadId },
        source: createLocalSource(threadId),
        scope: "read",
      });
      callback!.beginAuthorization(
        `https://example.com/authorize?state=${encodeURIComponent(state)}`,
      );
      return state;
    }

    function deliverCallback(state: string): Promise<Response> {
      return fetch(
        `http://127.0.0.1:${callback!.port}/api/oauth/callback/eval-oauth?state=${encodeURIComponent(state)}&code=eval-oauth-code&jr_local_relay=complete`,
      );
    }

    function holdTokenExchange() {
      let onRequest!: () => void;
      const requested = new Promise<void>((resolve) => {
        onRequest = resolve;
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      mswServer.use(
        http.post(
          EVAL_OAUTH_TOKEN_ENDPOINT,
          async () => {
            onRequest();
            await released;
          },
          { once: true },
        ),
      );
      return { release, requested };
    }

    it("ignores a duplicate callback from an earlier authorization", async () => {
      const first = await beginAuthorization();
      await expect(deliverCallback(first)).resolves.toMatchObject({
        status: 200,
      });
      await callback!.waitForAuthorization();

      const second = await beginAuthorization();
      await expect(deliverCallback(first)).resolves.toMatchObject({
        status: 409,
      });
      await expect(deliverCallback(second)).resolves.toMatchObject({
        status: 200,
      });
      await callback!.waitForAuthorization();
      expect(syncedCredentials).toBe(2);
    });

    it("lets a later authorization replace a canceled wait", async () => {
      const first = await beginAuthorization();
      callback!.cancelAuthorization();
      const second = await beginAuthorization();

      await expect(deliverCallback(first)).resolves.toMatchObject({
        status: 409,
      });
      await expect(deliverCallback(second)).resolves.toMatchObject({
        status: 200,
      });
      await callback!.waitForAuthorization();
      expect(syncedCredentials).toBe(1);
    });

    it("rejects a malformed provider path and keeps the authorization", async () => {
      const state = await beginAuthorization();

      const response = await fetch(
        `http://127.0.0.1:${callback!.port}/api/oauth/callback/mcp/%?state=${encodeURIComponent(state)}`,
      );

      expect(response.status).toBe(404);
      await expect(deliverCallback(state)).resolves.toMatchObject({
        status: 200,
      });
      await callback!.waitForAuthorization();
    });

    it("bounds a malformed Host header to a client error", async () => {
      const status = await new Promise<number | undefined>(
        (resolve, reject) => {
          const request = httpRequest(
            {
              headers: { host: "[" },
              hostname: "127.0.0.1",
              path: "/",
              port: callback!.port,
            },
            (response) => {
              response.resume();
              resolve(response.statusCode);
            },
          );
          request.on("error", reject);
          request.end();
        },
      );

      expect(status).toBe(400);
    });

    it("stops the wait timeout while a provider callback is processing", async () => {
      const tokenExchange = holdTokenExchange();
      const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const state = await beginAuthorization();
      const waitTimeout = setTimeoutSpy.mock.results.at(-1)?.value;

      const response = deliverCallback(state);
      await tokenExchange.requested;

      expect(clearTimeoutSpy).toHaveBeenCalledWith(waitTimeout);
      tokenExchange.release();
      await expect(response).resolves.toMatchObject({ status: 200 });
      await callback!.waitForAuthorization();
    });

    it("bounds provider callback processing with a separate timeout", async () => {
      const tokenExchange = holdTokenExchange();
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const state = await beginAuthorization();

      const response = deliverCallback(state);
      await tokenExchange.requested;
      const processingTimer = [...setTimeoutSpy.mock.calls]
        .reverse()
        .find((call) => call[1] === 60_000)?.[0];
      expect(processingTimer).toEqual(expect.any(Function));

      (processingTimer as () => void)();

      await expect(callback!.waitForAuthorization()).rejects.toThrow(
        "Timed out completing OAuth authorization",
      );
      await expect(response).resolves.toMatchObject({ status: 504 });
      tokenExchange.release();
      await vi.waitFor(() => expect(syncedCredentials).toBe(1));
    });
  });
});
