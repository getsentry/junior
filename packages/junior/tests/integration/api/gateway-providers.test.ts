import { Hono } from "hono";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { createAppContext, type AppContext } from "@/app/context";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { gatewayProvidersSchema } from "@/api/schema";
import { readChatConfig } from "@/chat/config";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { Api, Model, StreamOptions } from "@earendil-works/pi-ai/compat";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import { cacheKeyPrefix, createCache } from "@/chat/state/cache";
import { emulatedModelClient, setModelRules } from "../../fixtures/ai-emulator";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const BASE_URL = "https://junior.example.com";
const MODEL_ID = readChatConfig(process.env).bot.modelId;
const ADMIN = "admin@example.com";
const PERSON = "person@example.com";
const UNLISTED_MODEL = "openai/gpt-6-astra";
const SERVED: Record<string, string[]> = {
  [MODEL_ID]: ["anthropic", "bedrock", "claudeaws", "vertex"],
  [UNLISTED_MODEL]: ["azure", "openai"],
};

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app;
}

async function setEnabled(
  app: Awaited<ReturnType<typeof authenticatedApi>>,
  enabled: string[] | null,
) {
  return await app.request(`${BASE_URL}/api/gateway-providers`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}

// The Messages request body that one model call sends to the gateway.
async function echoPayload(
  model: Model<Api>,
  _context: unknown,
  options?: StreamOptions,
) {
  const payload = { model: model.id, messages: [] };
  return (await options?.onPayload?.(payload, model)) ?? payload;
}
const sentBody = (modelId: string) =>
  withEnabledGatewayProviders(testApp(), echoPayload)(
    resolveGatewayModel(modelId),
    {},
  );

describe("gateway providers API", () => {
  beforeEach(async () => {
    // Stands in for the gateway endpoints list of each model.
    const cache = createCache(testApp().state, "gateway-served-providers");
    for (const [modelId, providers] of Object.entries(SERVED)) {
      await cache.getOrLoad(modelId, async () => ({
        value: providers,
        ttlMs: 60 * 60_000,
      }));
    }
    await resolveViewerUser(testApp(), ADMIN);
    await resolveViewerUser(testApp(), PERSON);
    await setUserAdminFromSql(testApp(), testApp().sql.db(), ADMIN, true);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await setEnabled(await authenticatedApi(ADMIN), null);
  });

  it("keeps model calls on the enabled providers that serve each model", async () => {
    const admin = await authenticatedApi(ADMIN);
    const person = await authenticatedApi(PERSON);

    // Routing changes for everyone, so only an admin can read or change it.
    expect(
      (await person.request(`${BASE_URL}/api/gateway-providers`)).status,
    ).toBe(403);
    expect((await setEnabled(person, ["anthropic"])).status).toBe(403);

    // By default every provider is enabled and no filter is sent.
    const initial = await admin.request(`${BASE_URL}/api/gateway-providers`);
    expect(gatewayProvidersSchema.parse(await initial.json())).toEqual({
      enabled: null,
      providers: ["anthropic", "bedrock", "claudeaws", "vertex"],
      models: [
        {
          id: MODEL_ID,
          providers: ["anthropic", "bedrock", "claudeaws", "vertex"],
        },
      ],
    });
    expect(await sentBody(MODEL_ID)).toEqual({
      model: MODEL_ID,
      messages: [],
    });

    expect((await setEnabled(admin, ["anthropic"])).status).toBe(200);
    const saved = await admin.request(`${BASE_URL}/api/gateway-providers`);
    expect(gatewayProvidersSchema.parse(await saved.json()).enabled).toEqual([
      "anthropic",
    ]);
    expect(await sentBody(MODEL_ID)).toEqual({
      model: MODEL_ID,
      messages: [],
      providerOptions: { gateway: { only: ["anthropic"] } },
    });
    // No enabled provider serves this model, so it stays unfiltered.
    expect(await sentBody(UNLISTED_MODEL)).toEqual({
      model: UNLISTED_MODEL,
      messages: [],
    });
  });

  it("keeps the setting when the provider lookup fails", async () => {
    const admin = await authenticatedApi(ADMIN);
    await setEnabled(admin, ["anthropic"]);
    await testApp().state.delete(
      `${cacheKeyPrefix("gateway-served-providers")}${MODEL_ID}`,
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 503 }),
    );

    expect((await setEnabled(admin, ["bedrock"])).status).toBe(500);
    expect(
      await testApp().state.get("junior:gateway:enabled_providers"),
    ).toEqual(["anthropic"]);
  });

  it("reuses the setting in process memory for a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const admin = await authenticatedApi(ADMIN);
    const state = testApp().state;
    await setEnabled(admin, ["anthropic"]);
    const only = (providers: string[]) => ({
      model: MODEL_ID,
      messages: [],
      providerOptions: { gateway: { only: providers } },
    });
    expect(await sentBody(MODEL_ID)).toEqual(only(["anthropic"]));

    // Another process saves a new list. This process keeps its copy, and a
    // model call makes no state read.
    await state.set("junior:gateway:enabled_providers", ["bedrock"]);
    const reads = vi.spyOn(state, "get");
    expect(await sentBody(MODEL_ID)).toEqual(only(["anthropic"]));
    expect(reads).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 61_000);
    expect(await sentBody(MODEL_ID)).toEqual(only(["bedrock"]));
    expect(reads).toHaveBeenCalled();

    // A save in this process applies to the next model call right away.
    await setEnabled(admin, null);
    expect(await sentBody(MODEL_ID)).toEqual({
      model: MODEL_ID,
      messages: [],
    });
  });

  it("sends each app's model calls through that app's own state", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await setModelRules([{ reply: [{ type: "text", text: "ok" }] }]);
    const baseApp = testApp();
    const reads = new Map<string, MockInstance<AppContext["state"]["get"]>>();
    const watch = (name: string, app: AppContext) => {
      reads.set(name, vi.spyOn(app.state, "get"));
      return app;
    };
    const newApp = (name: string) =>
      watch(
        name,
        createAppContext({
          config: baseApp.config,
          paths: baseApp.paths,
          sandboxProvider: createSandboxProvider,
        }),
      );
    // One model call of `app`: whether it failed, and the apps whose state
    // it read for the setting.
    const modelCall = async (app: AppContext) => {
      for (const spy of reads.values()) spy.mockClear();
      const reply = await emulatedModelClient(app).complete(
        {
          model: {
            id: MODEL_ID,
            reasoning: "none",
            recordContent: false,
            refusalFallbackId: null,
          },
          session: "model-streams",
          context: {
            messages: [{ role: "user", content: "hi", timestamp: Date.now() }],
          },
        },
        new AbortController().signal,
      );
      const read = [...reads]
        .filter(([, spy]) =>
          spy.mock.calls.some(
            ([key]) => key === "junior:gateway:enabled_providers",
          ),
        )
        .map(([name]) => name);
      return { failed: reply.failure !== undefined, read };
    };
    watch("test", baseApp);

    const appA = newApp("A");
    try {
      expect(await modelCall(appA)).toEqual({ failed: false, read: ["A"] });
      const appB = newApp("B");
      try {
        // A's copy of the setting is fresh, but B reads its own state.
        expect(await modelCall(appB)).toEqual({ failed: false, read: ["B"] });
        expect(await modelCall(appA)).toEqual({ failed: false, read: [] });
      } finally {
        await appB.close();
      }
      // Let every copy expire, so each call reads its app's state again.
      vi.setSystemTime(Date.now() + 61_000);
      expect(await modelCall(appA)).toEqual({ failed: false, read: ["A"] });
      // A closed app's call tries only its own state, which throws, so the
      // call fails and reaches no other app.
      expect(await modelCall(appB)).toEqual({ failed: true, read: ["B"] });
    } finally {
      await appA.close();
    }
    expect(await modelCall(baseApp)).toEqual({ failed: false, read: ["test"] });
  });
});
