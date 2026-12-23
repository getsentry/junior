import type { AppContext } from "@/app/context";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import { CACHE_LOAD_TIMEOUT_MS, type User } from "@sentry/junior-plugin-api";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import { resolveObjectLinks } from "@/chat/object-cards/resolve";
import type { JuniorApiEnv } from "@/operations/route-env";
import { objectLinksReportSchema } from "@/api/schema";
import { putMcpStoredOAuthCredentials } from "@/chat/mcp/auth-store";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { juniorThreadAnnotations } from "@/db/schema";
import { defineJuniorPlugins } from "@/plugins";
import { BASE_MS, seedThread } from "../../fixtures/thread-retention";
import { testViewer } from "../../fixtures/user";
import { mswServer } from "../../msw/server";
import { createTestApp } from "../../fixtures/test-app";

const MCP_URL = "https://mcp.linear.app/mcp";
const ISSUE_URL = "https://linear.app/acme/issue/ENG-123/fix-login-redirect";
const ISSUE_UUID = "8a87ba83-4e33-4c81-8751-a885a554e2fd";

const ENG_123 = {
  id: "ENG-123",
  uuid: ISSUE_UUID,
  title: "Fix login redirect",
  description: "Users land on a blank page after they sign in.",
  url: ISSUE_URL,
  status: "In Progress",
  assignee: "Sam",
  priority: { value: 2, name: "High" },
  project: "Quality",
  labels: ["Bug"],
  updatedAt: "2026-09-25T14:00:00.000Z",
};

const ISSUES: Record<string, Record<string, unknown>> = {
  "ENG-123": ENG_123,
  "WEB-9": ENG_123,
};

const ENG_123_ENTITY = {
  id: ISSUE_UUID,
  type: "Issue",
  updatedAt: ENG_123.updatedAt,
  title: ENG_123.title,
  identifier: "ENG-123",
  status: ENG_123.status,
  priority: "High",
  team: {
    id: "5c3af793-df71-4fe2-991c-443f77718f45",
    name: "Engineering",
    key: "ENG",
  },
  project: {
    id: "75de8c9d-0eb9-49ce-89fb-50d6acd5794d",
    name: "Quality",
    identifier: "P-ENG-1",
  },
  assignee: { id: "a2814273-31ba-4dba-848d-742943992f2f", name: "Sam" },
  cycle: null,
  labels: [{ id: "bb211828-f9b9-40ed-800a-94349f505f08", name: "Bug" }],
  dueDate: null,
  trashed: false,
  entityName: "Issue",
};

const OLD_TOOLS = [
  { name: "get_issue", annotations: { readOnlyHint: true } },
  { name: "save_issue", annotations: { readOnlyHint: false } },
];
const NEW_TOOLS = [
  { name: "RetrieveEntities", annotations: { readOnlyHint: true } },
  { name: "CreateIssue", annotations: { readOnlyHint: false } },
];

function retrievedIssue(
  id: string,
  select: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!ISSUES[id]) return undefined;
  return {
    ...ENG_123_ENTITY,
    ...(select?.["url"] ? { url: ISSUE_URL } : undefined),
    ...(select?.["description"]
      ? { description: ENG_123.description }
      : undefined),
  };
}

function fakeLinearMcp(
  app: AppContext,
  access: Record<string, string[]>,
  newToolSet: string[] = [],
) {
  const calls: string[] = [];
  const linear: { down: boolean; stall?: () => void } = { down: false };
  mswServer.use(
    http.get(MCP_URL, () => new HttpResponse(null, { status: 405 })),
    http.post(MCP_URL, async ({ request }) => {
      if (linear.down) return new HttpResponse(null, { status: 503 });
      const person = (request.headers.get("authorization") ?? "").replace(
        /^Bearer (\w+)-access$/,
        "$1",
      );
      const message = (await request.json()) as {
        id?: number;
        method: string;
        params?: {
          arguments?: {
            id?: string;
            entities?: Array<{ id: string }>;
            selectByType?: { Issue?: Record<string, unknown> };
          };
          name?: string;
          protocolVersion?: string;
        };
      };
      const result = (value: unknown) =>
        HttpResponse.json({ jsonrpc: "2.0", id: message.id, result: value });
      switch (message.method) {
        case "initialize":
          return result({
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "linear-mcp", version: "1.0.0" },
          });
        case "tools/list":
          return result({
            tools: (newToolSet.includes(person) ? NEW_TOOLS : OLD_TOOLS).map(
              (tool) => ({ ...tool, inputSchema: { type: "object" } }),
            ),
          });
        case "tools/call": {
          if (linear.stall) {
            linear.stall();
            return new Promise<never>(() => {});
          }
          const args = message.params?.arguments;
          const id = args?.id ?? args?.entities?.[0]?.id ?? "";
          calls.push(`${person} ${message.params?.name} ${id}`);
          const issue = ISSUES[id];
          if (!issue || !access[person]?.includes(String(issue["id"]))) {
            return result({
              isError: true,
              content: [{ type: "text", text: `Entity not found: Issue` }],
            });
          }
          const body = args?.entities
            ? { entities: [retrievedIssue(id, args.selectByType?.Issue)] }
            : issue;
          return result({
            content: [{ type: "text", text: JSON.stringify(body) }],
          });
        }
        default:
          return new HttpResponse(null, { status: 202 });
      }
    }),
  );

  async function connect(viewer: User, person: string) {
    await putMcpStoredOAuthCredentials(app, viewer.id, "linear", {
      clientInformation: { client_id: "junior-linear-client" },
      tokens: { access_token: `${person}-access`, token_type: "bearer" },
    });
  }

  return { calls, connect, linear };
}

function signedInApi(app: AppContext, viewer: User) {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app }));
  return api;
}

async function readCards(app: AppContext, viewer: User, urls: string[]) {
  const query = new URLSearchParams(urls.map((url) => ["url", url]));
  const response = await signedInApi(app, viewer).request(
    `http://localhost/api/objects?${query}`,
  );
  expect(response.status).toBe(200);
  const body = await response.text();
  return {
    body,
    objects: objectLinksReportSchema.parse(JSON.parse(body)).objects,
  };
}

async function seedIdentifierTicket(
  app: AppContext,
  identifier = "ENG-123",
  url = `https://linear.app/acme/issue/${identifier}`,
) {
  const threadId = `conversation-${randomUUID()}`;
  await seedThread(app.sql, {
    threadId,
    lastActivityAtMs: BASE_MS,
  });
  await createPluginAnnotations({
    threadId,
    db: app.sql.db(),
    plugin: "linear",
  }).upsert({
    kind: "object",
    objectType: "task",
    key: identifier,
    subject: { id: identifier, kind: "issue" },
    title: "Login redirect",
    url,
  });
  return threadId;
}

async function savedTicket(app: AppContext, threadId: string) {
  return await app.sql
    .db()
    .select({
      annotation: juniorThreadAnnotations.annotation,
      subjectId: juniorThreadAnnotations.subjectId,
      subjectKind: juniorThreadAnnotations.subjectKind,
      updatedAt: juniorThreadAnnotations.updatedAt,
    })
    .from(juniorThreadAnnotations)
    .where(eq(juniorThreadAnnotations.threadId, threadId));
}

describe("Linear issue link cards", () => {
  let app: AppContext;

  beforeEach(async () => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
    ({ context: app } = await createTestApp({
      dashboard: { disabled: true },
      plugins: defineJuniorPlugins([linearPlugin()]),
    }));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
  });

  it("shows an issue card from one read to a viewer whose Linear login opens the issue, and rekeys older Tickets to its uuid", async () => {
    const linear = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await linear.connect(alice, "alice");
    const threadId = await seedIdentifierTicket(app);
    const [before] = await savedTicket(app, threadId);
    const otherThreadId = await seedIdentifierTicket(
      app,
      "ENG-123",
      "https://linear.app/other-team/issue/ENG-123/payroll-export",
    );
    const otherBefore = await savedTicket(app, otherThreadId);

    const { objects } = await readCards(app, alice, [ISSUE_URL]);

    expect(objects).toEqual([
      {
        url: ISSUE_URL,
        object: {
          kind: "object",
          objectType: "task",
          plugin: "linear",
          key: "ENG-123",
          subject: { id: ISSUE_UUID, kind: "issue" },
          label: "ENG-123",
          title: "Fix login redirect",
          description: "Users land on a blank page after they sign in.",
          url: ISSUE_URL,
          status: "In Progress",
          displayType: "Issue",
          sourceUpdatedAt: "2026-09-25T14:00:00.000Z",
          facts: {
            type: "task",
            assignees: ["Sam"],
            priority: "High",
            project: "Quality",
            labels: ["Bug"],
          },
        },
      },
    ]);
    const { objects: bare } = await readCards(app, alice, [
      "https://linear.app/acme/issue/eng-123",
    ]);
    expect(bare.map((card) => card.object.key)).toEqual(["ENG-123"]);
    expect(linear.calls).toEqual(["alice get_issue ENG-123"]);
    expect(await savedTicket(app, threadId)).toEqual([
      { ...before, subjectId: ISSUE_UUID },
    ]);
    expect(await savedTicket(app, otherThreadId)).toEqual(otherBefore);
  });

  it("shows the same issue card to a viewer whose Linear login has the new tool set", async () => {
    const linear = fakeLinearMcp(
      app,
      { alice: ["ENG-123"], dana: ["ENG-123"] },
      ["dana"],
    );
    const alice = testViewer("alice@example.com");
    await linear.connect(alice, "alice");
    const dana = testViewer("dana@example.com");
    await linear.connect(dana, "dana");
    const threadId = await seedIdentifierTicket(app);
    const [before] = await savedTicket(app, threadId);

    const { objects: oldSet } = await readCards(app, alice, [ISSUE_URL]);
    const { objects: newSet } = await readCards(app, dana, [ISSUE_URL]);

    expect(newSet).toEqual(oldSet);
    expect(newSet.map((card) => card.object)).toMatchObject([
      {
        key: "ENG-123",
        subject: { id: ISSUE_UUID, kind: "issue" },
        url: ISSUE_URL,
        description: ENG_123.description,
      },
    ]);
    expect(linear.calls).toEqual([
      "alice get_issue ENG-123",
      "dana RetrieveEntities ENG-123",
    ]);
    expect(await savedTicket(app, threadId)).toEqual([
      { ...before, subjectId: ISSUE_UUID },
    ]);
  });

  it("shows the last card with when it was fetched when Linear fails after the card's TTL", async () => {
    const { connect, linear } = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await connect(alice, "alice");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const { objects: fresh } = await readCards(app, alice, [ISSUE_URL]);
      expect(fresh.map((card) => card.object.title)).toEqual([
        "Fix login redirect",
      ]);
      expect(fresh[0]?.object).not.toHaveProperty("fetchedAt");

      linear.down = true;
      vi.setSystemTime(start + 10 * 60_000);
      const { objects: stale } = await readCards(app, alice, [ISSUE_URL]);
      expect(stale.map((card) => card.object)).toMatchObject([
        {
          fetchedAt: new Date(start).toISOString(),
          title: "Fix login redirect",
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a page load only the card that a live read kept fresh, and calls no Linear", async () => {
    const linear = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await linear.connect(alice, "alice");
    const pageLoad = async () =>
      (
        await resolveObjectLinks(app, alice, [ISSUE_URL], {
          cacheOnly: true,
        })
      ).map((card) => card.object.title);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      expect(await pageLoad()).toEqual([]);
      await readCards(app, alice, [ISSUE_URL]);
      expect(await pageLoad()).toEqual(["Fix login redirect"]);
      expect(linear.calls).toEqual(["alice get_issue ENG-123"]);

      vi.setSystemTime(start + 10 * 60_000);
      expect(await pageLoad()).toEqual([]);
      expect(linear.calls).toEqual(["alice get_issue ENG-123"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a card read within the cache load timeout when Linear stalls", async () => {
    const { connect, linear } = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await connect(alice, "alice");
    const stalled = new Promise<void>((resolve) => {
      linear.stall = resolve;
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const pending = readCards(app, alice, [ISSUE_URL]).finally(() => {
        settled = true;
      });
      await stalled;
      await vi.advanceTimersByTimeAsync(CACHE_LOAD_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect((await pending).objects).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a moved issue from a link with its old identifier, and rekeys Tickets saved under that identifier", async () => {
    const linear = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await linear.connect(alice, "alice");
    const threadId = await seedIdentifierTicket(app, "WEB-9");
    const [before] = await savedTicket(app, threadId);

    const { objects } = await readCards(app, alice, [
      "https://linear.app/acme/issue/WEB-9/fix-login-redirect",
    ]);

    expect(objects.map((card) => card.object)).toMatchObject([
      { key: "ENG-123", subject: { id: ISSUE_UUID, kind: "issue" } },
    ]);
    expect(await savedTicket(app, threadId)).toEqual([
      { ...before, subjectId: ISSUE_UUID },
    ]);
  });

  it("shows nothing of an issue to a viewer who cannot open it or has not connected Linear", async () => {
    const linear = fakeLinearMcp(app, { alice: ["ENG-123"] });
    await linear.connect(testViewer("alice@example.com"), "alice");
    const bob = testViewer("bob@example.com");
    await linear.connect(bob, "bob");
    const carol = testViewer("carol@example.com");
    const threadId = await seedIdentifierTicket(app);
    const before = await savedTicket(app, threadId);

    for (const viewer of [bob, carol]) {
      const { body, objects } = await readCards(app, viewer, [ISSUE_URL]);
      expect(objects).toEqual([]);
      expect(body).not.toContain("login redirect");
    }
    expect(linear.calls).toEqual(["bob get_issue ENG-123"]);
    expect(await savedTicket(app, threadId)).toEqual(before);
  });

  it("shows nothing when the viewer's workspace has another issue with the same identifier", async () => {
    const linear = fakeLinearMcp(app, { alice: ["ENG-123"] });
    const alice = testViewer("alice@example.com");
    await linear.connect(alice, "alice");

    const { objects } = await readCards(app, alice, [
      "https://linear.app/other-team/issue/ENG-123/fix-login-redirect",
    ]);

    expect(objects).toEqual([]);
  });
});
