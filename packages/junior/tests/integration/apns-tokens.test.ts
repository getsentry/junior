import { generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/operations/route-env";
import { notificationSettingsSchema } from "@/api/schema/notification";
import type { AppContext } from "@/app/context";
import { listPushTokens, savePushToken } from "@/chat/notifications/store";
import { resolveViewerUserFromSql } from "@/chat/identities/viewer";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";

const testApp = useAppContext();
const BROWSER_URL = "https://fcm.googleapis.com/fcm/send/browser";

async function person(app: AppContext, email: string) {
  const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!user) throw new Error(`no user for ${email}`);
  return user;
}

describe("Apple push tokens", () => {
  it("saves Apple push tokens only for the app's bundle IDs, and lets only their owner list and remove devices", async () => {
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const apnsApp = patchConfig(testApp(), {
      apns: {
        keyId: "KEY1234567",
        privateKey: privateKey.export({
          format: "pem",
          type: "pkcs8",
        }) as string,
        teamId: "TEAM123456",
      },
    });
    const ana = await person(apnsApp, "ana@example.com");
    let signedIn = ana;
    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      context.set("viewer", signedIn);
      await next();
    });
    api.route("/", createJuniorApi({ app: apnsApp }));
    const token = "ab".repeat(32);
    const request = (method: string, body: Record<string, string>) =>
      api.request("http://localhost/api/notifications/apns-tokens", {
        body: JSON.stringify({ token, ...body }),
        headers: { "content-type": "application/json" },
        method,
      });
    const save = (body: Record<string, string>) =>
      request("POST", { environment: "development", ...body });
    expect((await save({ bundleId: "com.example.other" })).status).toBe(400);
    expect(
      (await save({ bundleId: "io.sentry.junior", deviceName: "iPad" })).status,
    ).toBe(200);
    expect(
      (
        await save({
          bundleId: "io.sentry.junior.widgets",
          kind: "apns_widget",
        })
      ).status,
    ).toBe(200);
    const kinds = async () =>
      (await listPushTokens(apnsApp.sql.db(), ana.id, ["apns", "apns_widget"]))
        .map((stored) => stored.kind)
        .sort();
    expect(await kinds()).toEqual(["apns", "apns_widget"]);

    await savePushToken(
      apnsApp.sql.db(),
      ana.id,
      {
        kind: "web",
        endpoint: BROWSER_URL,
        keys: { auth: "auth", p256dh: "p256dh" },
      },
      Date.now(),
    );
    const settings = notificationSettingsSchema.parse(
      await (await api.request("http://localhost/api/notifications")).json(),
    );
    const browser = settings.devices.find(({ kind }) => kind === "web")!;
    expect(browser.endpoint).toBe(BROWSER_URL);
    expect(settings.devices.map(({ kind }) => kind).sort()).toEqual([
      "apns",
      "web",
    ]);
    const removeBrowser = async () => {
      const response = await api.request(
        `http://localhost/api/notifications/devices/${browser.id}`,
        { method: "DELETE" },
      );
      return notificationSettingsSchema.parse(await response.json()).devices;
    };
    signedIn = await person(apnsApp, "bo@example.com");
    expect(await removeBrowser()).toEqual([]);
    expect(
      await listPushTokens(apnsApp.sql.db(), ana.id, ["web"]),
    ).toHaveLength(1);
    signedIn = ana;
    expect(await removeBrowser()).toMatchObject([
      { kind: "apns", name: "iPad", token },
    ]);

    expect((await request("DELETE", { kind: "apns" })).status).toBe(200);
    expect(await kinds()).toEqual(["apns_widget"]);
  });
});
