import type { AppContext } from "@/app/context";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createDashboardApp } from "../src/app";
// The wrapper belongs to the example app, so no Junior package ships it.
// It runs here, against the real dashboard app.
import { withLivePreview } from "../../../apps/example/live-preview";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

const TOKEN = "jr_live_token";

// A stand-in for the live deployment. It accepts only TOKEN, like a
// personal token on a real deployment.
let live: Server;
let liveOrigin: string;
const liveRequests: {
  headers: IncomingHttpHeaders;
  url?: string | undefined;
}[] = [];

beforeAll(async () => {
  live = createServer((request, response) => {
    liveRequests.push({ headers: request.headers, url: request.url });
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "unauthenticated" }));
      return;
    }
    if (request.url === "/api/moved") {
      response.writeHead(302, { location: "/api/threads" });
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "live=1",
      "x-junior-dashboard-build": "dashboard-live0000.js",
    });
    response.end(JSON.stringify({ url: request.url }));
  });
  await new Promise<void>((resolve) => live.listen(0, "127.0.0.1", resolve));
  liveOrigin = `http://127.0.0.1:${(live.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => live.close(resolve));
});

afterEach(() => {
  liveRequests.length = 0;
});

function dashboard(context: AppContext) {
  return withLivePreview(
    createDashboardApp({
      app: context,
      agentName: "Junior",
      allowedDomains: [],
      authRequired: false,
      mockConversations: true,
    }),
    liveOrigin,
  );
}

function withToken(token: string): HeadersInit {
  return { cookie: `other=1; junior_live_token=${token}` };
}

function sendToken(token: string, origin: string): Request {
  return new Request("http://preview/?live", {
    body: new URLSearchParams({ token }),
    headers: { origin },
    method: "POST",
  });
}

describe("dashboard live preview", () => {
  it("serves mock data without credentials", async () => {
    const app = dashboard(appContext);

    const api = await app.fetch(new Request("http://preview/api/me"));
    const page = await app.fetch(new Request("http://preview/"));
    const html = await page.text();

    expect(api.status).toBe(200);
    expect(liveRequests).toEqual([]);
    expect(html).toContain("Demo data.");
    expect(html).not.toContain("delete window.__JUNIOR_DASHBOARD_BOOTSTRAP__");
    // Every bottom offset of the banner clears a home indicator.
    const offsets = [...html.matchAll(/bottom:([^;}]+)/g)].map(
      (match) => match[1],
    );
    expect(offsets.length).toBeGreaterThan(1);
    for (const offset of offsets) {
      expect(offset).toContain("env(safe-area-inset-bottom)");
    }
    // Tall desktop windows raise it over the nav pane's two-row spend footer.
    expect(html).toContain(
      "@media (min-width:768px) and (min-height:45rem){#junior-preview-banner{bottom:calc(5.75rem + env(safe-area-inset-bottom))}}",
    );
  });

  it("asks for a personal token until the live deployment accepts one", async () => {
    const app = dashboard(appContext);

    const missing = await app.fetch(new Request("http://preview/?live"));
    const stale = await app.fetch(
      new Request("http://preview/?live", { headers: withToken("revoked") }),
    );
    const accepted = await app.fetch(
      new Request("http://preview/?live", { headers: withToken(TOKEN) }),
    );

    expect(missing.status).toBe(200);
    const html = await missing.text();
    expect(html).toContain(`${liveOrigin}/settings/api-tokens?preview=`);
    expect(html).toContain("?name=Live+preview+on+preview");
    expect(stale.status).toBe(200);
    expect(stale.headers.get("set-cookie")).toContain(
      "junior_live_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
    );
    expect(accepted.status).toBe(302);
    expect(accepted.headers.get("set-cookie")).toBeNull();
    expect(accepted.headers.get("location")).toBe("http://preview/");
  });

  it("keeps a token that the live deployment or the paste form sends", async () => {
    const app = dashboard(appContext);

    const fromLive = await app.fetch(sendToken(TOKEN, liveOrigin));
    const pasted = await app.fetch(sendToken(TOKEN, "https://preview"));

    for (const response of [fromLive, pasted]) {
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/");
      expect(response.headers.get("set-cookie")).toBe(
        `junior_live_token=${TOKEN}; Path=/; HttpOnly; SameSite=Lax`,
      );
    }
  });

  it("refuses a token from another site or one the live deployment rejects", async () => {
    const app = dashboard(appContext);

    const otherSite = await app.fetch(sendToken(TOKEN, "https://evil.example"));
    const rejected = await app.fetch(sendToken("wrong", liveOrigin));

    expect(otherSite.status).toBe(403);
    expect(otherSite.headers.get("set-cookie")).toBeNull();
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("set-cookie")).toBeNull();
    // The other site never reaches the live deployment.
    expect(
      liveRequests.map((request) => request.headers.authorization),
    ).toEqual(["Bearer wrong"]);
  });

  it("forwards API reads to the live deployment with the token", async () => {
    const app = dashboard(appContext);

    const api = await app.fetch(
      new Request("http://preview/api/threads?q=deploy", {
        headers: {
          cookie: `preview=1; junior_live_token=${TOKEN}`,
          "x-junior-detail-version": "v1",
        },
      }),
    );
    const page = await app.fetch(
      new Request("http://preview/", { headers: withToken(TOKEN) }),
    );
    const html = await page.text();

    expect(await api.json()).toEqual({ url: "/api/threads?q=deploy" });
    expect(api.headers.get("set-cookie")).toBeNull();
    // The live build differs on purpose, so the page must not see it.
    expect(api.headers.get("x-junior-dashboard-build")).toBeNull();
    expect(liveRequests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    // Forward only the token, not the cookie that holds it.
    expect(liveRequests[0]?.headers.cookie).toBeUndefined();
    expect(liveRequests[0]?.headers["x-junior-detail-version"]).toBe("v1");
    expect(html).toContain("You are seeing a preview of");
    expect(html).toContain("delete window.__JUNIOR_DASHBOARD_BOOTSTRAP__");
  });

  it("follows live redirects with the token", async () => {
    const app = dashboard(appContext);

    const response = await app.fetch(
      new Request("http://preview/api/moved", { headers: withToken(TOKEN) }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "/api/threads" });
    expect(liveRequests[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("keeps live data read-only", async () => {
    const app = dashboard(appContext);

    const response = await app.fetch(
      new Request("http://preview/api/threads", {
        body: "{}",
        headers: withToken(TOKEN),
        method: "POST",
      }),
    );

    expect(response.status).toBe(403);
    expect(liveRequests).toEqual([]);
  });

  it("reports a rejected token without restarting sign-in", async () => {
    const app = dashboard(appContext);

    const response = await app.fetch(
      new Request("http://preview/api/me", { headers: withToken("revoked") }),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("goes back to demo data on request", async () => {
    const app = dashboard(appContext);

    const live = await app.fetch(
      new Request("http://preview/", { headers: withToken(TOKEN) }),
    );
    const demo = await app.fetch(
      new Request("http://preview/?demo", { headers: withToken(TOKEN) }),
    );

    expect(await live.text()).toContain('href="/?demo"');
    expect(demo.status).toBe(302);
    expect(demo.headers.get("location")).toBe("/");
    expect(demo.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});
