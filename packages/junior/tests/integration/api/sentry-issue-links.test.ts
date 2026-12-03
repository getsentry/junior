import type { AppContext } from "@/app/context";
import type { User } from "@sentry/junior-plugin-api";
import { sentryPlugin } from "@sentry/junior-sentry";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { objectLinksReportSchema } from "@/api/schema";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { defineJuniorPlugins } from "@/plugins";
import { testViewer } from "../../fixtures/user";
import { mswServer } from "../../msw/server";
import { createTestApp } from "../../fixtures/test-app";

const SENTRY_SCOPE =
  "alerts:write event:write member:read org:read project:releases project:write team:write";
const ORG_READ_TOKEN = "org-read-token";

const ISSUE = {
  assignedTo: { email: "ada@example.com", name: "Ada Lovelace", type: "user" },
  count: "1234",
  culprit: "app/checkout.ts in submitOrder",
  id: "4567",
  lastSeen: "2026-07-01T10:00:00.000Z",
  level: "error",
  metadata: { type: "TypeError", value: "cart.total is undefined" },
  priority: "high",
  project: { id: "11", slug: "junior" },
  shortId: "JUNIOR-3ZK",
  stats: {
    "24h": [
      [1782896400, 0],
      [1782900000, 3],
      [1782903600, 12],
    ],
  },
  status: "unresolved",
  substatus: "regressed",
  title: "TypeError: cart.total is undefined",
  userCount: 56,
};

// A user feedback is an issue in the feedback category.
const FEEDBACK = {
  assignedTo: null,
  count: "1",
  culprit: "user",
  id: "7890",
  issueCategory: "feedback",
  lastSeen: "2026-07-01T11:00:00Z",
  level: "info",
  metadata: {
    contact_email: "reporter@example.com",
    message: "The footer says use -f to refresh, but -f is --fields.",
    name: "Rita Reporter",
    summary: "Wrong refresh flag in footer",
    title: "User Feedback: Wrong refresh flag in footer",
    value: "The footer says use -f to refresh, but -f is --fields.",
  },
  priority: "medium",
  project: { id: "12", slug: "cli" },
  shortId: "CLI-516",
  status: "ignored",
  substatus: "archived_forever",
  title: "User Feedback: Wrong refresh flag in footer",
  userCount: 1,
};

// Each org's region API host, as `links.regionUrl` names it.
const REGION_URLS: Record<string, string> = {
  "acme-eu": "https://de.sentry.io",
  rogue: "https://sentry.example.com",
  sentry: "https://us.sentry.io",
};

/**
 * Fake Sentry's org and issue APIs. `sentry.io` names each org's region.
 * The region host answers for its own orgs only. Each viewer token opens
 * the issue only when it is listed in `allowed`. The org read token reads
 * every issue.
 */
function fakeSentry(allowed: string[]) {
  const reads: string[] = [];
  const issueHosts: string[] = [];
  const orgReads: string[] = [];
  const issueRead: Parameters<typeof http.get>[1] = ({ params, request }) => {
    const host = new URL(request.url).host;
    const token = request.headers.get("authorization") ?? "none";
    issueHosts.push(`${host} ${params["org"]}`);
    reads.push(`${token} ${params["org"]}/${params["issueId"]}`);
    const issue = [ISSUE, FEEDBACK].find((item) =>
      [item.id, item.shortId].includes(String(params["issueId"])),
    );
    const known =
      REGION_URLS[String(params["org"])] === `https://${host}` && issue;
    if (!known) return new HttpResponse(null, { status: 404 });
    const canRead =
      token === `Bearer ${ORG_READ_TOKEN}` ||
      allowed.some((name) => token === `Bearer ${name}-token`);
    return canRead
      ? HttpResponse.json(issue)
      : new HttpResponse(null, { status: 403 });
  };
  mswServer.use(
    http.get("https://sentry.io/api/0/organizations/:org/", ({ params }) => {
      const org = String(params["org"]);
      orgReads.push(org);
      const regionUrl = REGION_URLS[org];
      return regionUrl
        ? HttpResponse.json({ slug: org, links: { regionUrl } })
        : new HttpResponse(null, { status: 404 });
    }),
    ...Object.values(REGION_URLS).map((origin) =>
      http.get(
        `${origin}/api/0/organizations/:org/issues/:issueId/`,
        issueRead,
      ),
    ),
  );
  return { issueHosts, orgReads, reads };
}

async function connectSentry(app: AppContext, viewer: User, name: string) {
  await createUserTokenStore(app).set(viewer.id, "sentry", {
    accessToken: `${name}-token`,
    expiresAt: Date.now() + 3_600_000,
    refreshToken: `${name}-refresh`,
    scope: SENTRY_SCOPE,
  });
}

async function readCards(app: AppContext, viewer: User, urls: string[]) {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app }));
  const query = new URLSearchParams(urls.map((url) => ["url", url]));
  const response = await api.request(`http://localhost/api/objects?${query}`);
  expect(response.status).toBe(200);
  const body = await response.text();
  return {
    body,
    objects: objectLinksReportSchema.parse(JSON.parse(body)).objects,
  };
}

describe("Sentry issue link cards", () => {
  let app: AppContext;

  beforeEach(async () => {
    vi.stubEnv("SENTRY_READ_TOKEN", ORG_READ_TOKEN);
    ({ context: app } = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([sentryPlugin()]),
    }));
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("shows an issue card to a viewer whose Sentry account can open it", async () => {
    const { reads } = fakeSentry(["alice"]);
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");
    const url = "https://sentry.sentry.io/issues/4567/";

    const { objects } = await readCards(app, alice, [url]);

    expect(objects).toEqual([
      {
        url,
        object: {
          kind: "object",
          objectType: "task",
          plugin: "sentry",
          key: "sentry/4567",
          label: "JUNIOR-3ZK",
          title: "TypeError: cart.total is undefined",
          url,
          displayType: "Sentry issue",
          status: "unresolved",
          description: "1,234 events, 56 users",
          sourceUpdatedAt: "2026-07-01T10:00:00.000Z",
          facts: {
            type: "task",
            summary: "app/checkout.ts in submitOrder",
            assignees: ["Ada Lovelace"],
            priority: "High",
            project: "junior",
            labels: ["error", "regressed"],
            trend: { label: "Events, last 24 hours", points: [0, 3, 12] },
          },
        },
      },
    ]);
    // Alice's own token checks access. Junior's org read token reads the
    // card.
    expect(reads).toEqual([
      "Bearer alice-token sentry/4567",
      `Bearer ${ORG_READ_TOKEN} sentry/4567`,
    ]);
  });

  it("resolves every issue URL form to the same issue", async () => {
    const { reads } = fakeSentry(["alice"]);
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");
    const urls = [
      "https://sentry.io/organizations/sentry/issues/4567/",
      "https://sentry.io/organizations/sentry/issues/4567/events/latest/?project=11",
      "https://sentry.sentry.io/issues/4567/events/recommended/",
      "https://sentry.sentry.io/issues/4567/events/0123456789abcdef0123456789abcdef/",
      "https://sentry.sentry.io/issues/JUNIOR-3ZK/",
    ];
    // Sentry pages that are not one issue claim no card and send nothing.
    const others = [
      "https://sentry.sentry.io/issues/errors-outages/",
      "https://sentry.sentry.io/issues/4567/tags/",
      "https://sentry.sentry.io/issues/4567/events/not-an-event/",
      "https://docs.sentry.sentry.io/issues/4567/",
    ];

    const { objects } = await readCards(app, alice, [...urls, ...others]);

    expect(objects.map((card) => card.url)).toEqual(urls);
    expect(new Set(objects.map((card) => card.object.key))).toEqual(
      new Set(["sentry/4567"]),
    );
    expect(reads.every((read) => /sentry\/(4567|JUNIOR-3ZK)$/.test(read))).toBe(
      true,
    );
  });

  it("shows a feedback card for every feedback URL form", async () => {
    fakeSentry(["alice"]);
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");
    const url =
      "https://sentry.sentry.io/feedback/?referrer=slack&feedbackSlug=cli%3A7890&project=12";
    const urls = [
      url,
      "https://sentry.sentry.io/issues/feedback/?feedbackSlug=cli:7890",
      "https://sentry.io/organizations/sentry/feedback/?feedbackSlug=cli:7890",
      "https://sentry.sentry.io/issues/7890/",
    ];
    // A feedback page that names no feedback claims no card.
    const others = [
      "https://sentry.sentry.io/feedback/",
      "https://sentry.sentry.io/feedback/?feedbackSlug=7890",
    ];

    const { body, objects } = await readCards(app, alice, [...urls, ...others]);

    expect(objects.map((card) => card.url)).toEqual(urls);
    expect(objects[0]?.object).toEqual({
      kind: "object",
      objectType: "task",
      plugin: "sentry",
      key: "sentry/7890",
      label: "CLI-516",
      title: "Wrong refresh flag in footer",
      url,
      displayType: "User feedback",
      status: "spam",
      facts: {
        type: "task",
        summary: "The footer says use -f to refresh, but -f is --fields.",
        assignees: [],
        project: "cli",
      },
    });
    // The card never names who sent the feedback.
    for (const text of ["Rita", "reporter@example.com"]) {
      expect(body).not.toContain(text);
    }
  });

  it("shows nothing of an issue to a viewer whose Sentry account cannot open it", async () => {
    const { reads } = fakeSentry([]);
    const bob = testViewer("bob@example.com");
    await connectSentry(app, bob, "bob");

    const { body, objects } = await readCards(app, bob, [
      "https://sentry.sentry.io/issues/4567/",
    ]);

    expect(objects).toEqual([]);
    for (const text of [ISSUE.title, ISSUE.shortId, "Ada", "junior"]) {
      expect(body).not.toContain(text);
    }
    // Only Bob's own token asks. Egress retries a 403 once. The card is
    // never read for him.
    expect(new Set(reads)).toEqual(new Set(["Bearer bob-token sentry/4567"]));
  });

  it("shows no card to a viewer who has not connected Sentry", async () => {
    const { reads } = fakeSentry(["alice"]);
    // Alice is connected. Her token must not stand in for Carol.
    await connectSentry(app, testViewer("alice@example.com"), "alice");

    const { objects } = await readCards(app, testViewer("carol@example.com"), [
      "https://sentry.sentry.io/issues/4567/",
    ]);

    expect(objects).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("sends each org's issue calls to its region host", async () => {
    const { issueHosts } = fakeSentry(["alice"]);
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");

    const { objects } = await readCards(app, alice, [
      "https://sentry.sentry.io/issues/4567/",
      "https://acme-eu.sentry.io/issues/4567/",
    ]);

    expect(objects.map((card) => card.object.key)).toEqual([
      "sentry/4567",
      "acme-eu/4567",
    ]);
    // The viewer check and the card read both go to the region host.
    expect([...issueHosts].sort()).toEqual([
      "de.sentry.io acme-eu",
      "de.sentry.io acme-eu",
      "us.sentry.io sentry",
      "us.sentry.io sentry",
    ]);
  });

  it("refuses a region host that is not a Sentry API host", async () => {
    const { issueHosts, orgReads, reads } = fakeSentry(["alice"]);
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");

    const { objects } = await readCards(app, alice, [
      "https://rogue.sentry.io/issues/4567/",
    ]);

    // Junior reads the org's region, then calls nothing there.
    expect(orgReads).toEqual(["rogue"]);
    expect(objects).toEqual([]);
    expect(issueHosts).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("retries a refused region lookup after a minute", async () => {
    const { orgReads } = fakeSentry(["alice"]);
    // The org read token is refused until Sentry grants it.
    let refused = true;
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/:org/", () =>
        refused ? new HttpResponse(null, { status: 403 }) : undefined,
      ),
    );
    const alice = testViewer("alice@example.com");
    await connectSentry(app, alice, "alice");
    const url = "https://sentry.sentry.io/issues/4567/";

    expect((await readCards(app, alice, [url])).objects).toEqual([]);
    refused = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);

    expect((await readCards(app, alice, [url])).objects).toHaveLength(1);
    expect(orgReads).toEqual(["sentry"]);
  });

  it("reads each issue once for every viewer and checks each viewer", async () => {
    const { orgReads, reads } = fakeSentry(["alice", "dave"]);
    const alice = testViewer("alice@example.com");
    const dave = testViewer("dave@example.com");
    await connectSentry(app, alice, "alice");
    await connectSentry(app, dave, "dave");
    const url = "https://sentry.sentry.io/issues/4567/";

    await readCards(app, alice, [url]);
    await readCards(app, alice, [url]);
    const { objects } = await readCards(app, dave, [url]);

    expect(objects).toHaveLength(1);
    expect(reads).toEqual([
      "Bearer alice-token sentry/4567",
      `Bearer ${ORG_READ_TOKEN} sentry/4567`,
      "Bearer dave-token sentry/4567",
    ]);
    // The org's region is looked up once.
    expect(orgReads).toEqual(["sentry"]);
  });
});
