import { generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { listPushTokens } from "@/chat/notifications/store";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";

const testApp = useAppContext();

describe("Apple push tokens", () => {
  it("saves Apple push tokens only for the app's bundle IDs", async () => {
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
    const ana = await resolveViewerUserFromSql(
      apnsApp,
      apnsApp.sql.db(),
      "ana@example.com",
    );
    if (!ana) throw new Error("no user for ana@example.com");
    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      context.set("viewer", ana);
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
    expect((await save({ bundleId: "io.sentry.junior" })).status).toBe(200);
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

    expect((await request("DELETE", { kind: "apns" })).status).toBe(200);
    expect(await kinds()).toEqual(["apns_widget"]);
  });
});
