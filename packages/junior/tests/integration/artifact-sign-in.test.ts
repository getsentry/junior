import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_OPEN_PATH,
  createArtifactOpenRoute,
} from "@/artifacts/sign-in";
import { createTestApp } from "../fixtures/test-app";
import { createTestBuild } from "../fixtures/test-build";
import { signedInViewer } from "../fixtures/user";

const BASE_URL = "https://junior.example.com";
const DOMAIN = "artifacts.test";
const HOST = `demo-x7k2.${DOMAIN}`;
const SESSION_SECONDS = 8 * 60 * 60;
const navigate = { "sec-fetch-mode": "navigate" };

async function createArtifactApp() {
  vi.stubEnv("JUNIOR_BASE_URL", BASE_URL);
  vi.stubEnv("JUNIOR_ARTIFACTS_DOMAIN", DOMAIN);
  return await createTestApp({
    build: await createTestBuild({
      createDashboardApp: () => ({
        fetch: () => new Response("dashboard", { status: 200 }),
      }),
    }),
    dashboard: { authRequired: false },
  });
}

describe("artifact host sign-in", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs a dashboard user in to one artifact host with a single-use code", async () => {
    const { app, context } = await createArtifactApp();
    const open = createArtifactOpenRoute(context, DOMAIN, SESSION_SECONDS);
    const viewer = await signedInViewer(context, "ada@example.com");

    // A page load without a session goes to the dashboard to sign in.
    const first = await app.fetch(
      new Request(`https://${HOST}/charts?tab=2`, { headers: navigate }),
    );
    expect(first.status).toBe(302);
    const openUrl = new URL(first.headers.get("location")!);
    expect(`${openUrl.origin}${openUrl.pathname}`).toBe(
      `${BASE_URL}${ARTIFACT_OPEN_PATH}`,
    );
    expect(openUrl.searchParams.get("next")).toBe("/charts?tab=2");

    const minted = await open.handler(new Request(openUrl), viewer);
    expect(minted.status).toBe(302);
    const callbackUrl = new URL(minted.headers.get("location")!);
    expect(callbackUrl.host).toBe(HOST);

    const signedInResponse = await app.fetch(
      new Request(callbackUrl, { headers: navigate }),
    );
    expect(signedInResponse.status).toBe(302);
    expect(signedInResponse.headers.get("location")).toBe("/charts?tab=2");
    const setCookie = signedInResponse.headers.get("set-cookie")!;
    expect(setCookie).toMatch(
      /^__Host-junior-artifact=[^;]+; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=None; Partitioned$/,
    );
    const cookie = setCookie.split(";", 1)[0]!;

    // Signed in: the host answers itself and never reaches the dashboard.
    const signedIn = await app.fetch(
      new Request(`https://${HOST}/charts`, { headers: { cookie } }),
    );
    expect(signedIn.status).toBe(404);
    expect(await signedIn.text()).not.toBe("dashboard");

    // The code works once. A second callback starts sign-in over.
    const reused = await app.fetch(
      new Request(callbackUrl, { headers: navigate }),
    );
    expect(reused.headers.get("set-cookie")).toBeNull();
    expect(reused.headers.get("location")).toContain(ARTIFACT_OPEN_PATH);
  });

  it("refuses a session from another artifact host and asset requests without one", async () => {
    const { app, context } = await createArtifactApp();
    const open = createArtifactOpenRoute(context, DOMAIN, SESSION_SECONDS);
    const viewer = await signedInViewer(context, "ada@example.com");
    const other = `other-a1b2.${DOMAIN}`;
    const minted = await open.handler(
      new Request(`${BASE_URL}${ARTIFACT_OPEN_PATH}?host=${other}&next=/`),
      viewer,
    );
    // A code for one host does not sign in on another.
    const wrongHost = new URL(minted.headers.get("location")!);
    wrongHost.host = HOST;
    const crossHost = await app.fetch(new Request(wrongHost));
    expect(crossHost.headers.get("set-cookie")).toBeNull();

    const signedInResponse = await app.fetch(
      new Request(minted.headers.get("location")!),
    );
    const otherCookie = signedInResponse.headers
      .get("set-cookie")!
      .split(";", 1)[0]!;

    const asset = await app.fetch(
      new Request(`https://${HOST}/_a/demo-x7k2/index.js`, {
        headers: { cookie: otherCookie, "sec-fetch-mode": "no-cors" },
      }),
    );
    expect(asset.status).toBe(401);

    const outside = await open.handler(
      new Request(`${BASE_URL}${ARTIFACT_OPEN_PATH}?host=evil.example&next=/`),
      viewer,
    );
    expect(outside.status).toBe(404);
  });
});
