import type { AppContext } from "@/app/context";
import { THREAD_DETAIL_VERSION_HEADER } from "@sentry/junior/api/schema";
import { createHash } from "node:crypto";
import { QueryClient } from "@tanstack/react-query";
import { webMessageId } from "@sentry/junior/api/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadReportEvent } from "@sentry/junior/api/schema";
import * as z from "zod";

import { createDashboardApp } from "../src/app";
import { auth, embeddedBootstrap } from "./dashboard-test-helpers";
import {
  ARCHIVED_THREAD_ID,
  resetMockThreadViewerState,
  setMockThreadArchived,
} from "../src/mock-reporting/fixtures";
import {
  DASHBOARD_BUILD_DRIFT_MESSAGE,
  dashboardBuildDrift,
} from "../src/client/dashboard-version";
import { DASHBOARD_BUILD_HEADER } from "../src/dashboard-version";
import {
  threadDetailQueryOptions,
  readThreadData,
  readThreadEvents,
} from "../src/client/threads/queries";
import {
  refreshSideReadsOnChange,
  threadSideReadQueryKey,
} from "../src/client/threads/threadSideReads";
import {
  INBOX_ITEMS_QUERY_KEY,
  inboxItemListQueryKey,
} from "../src/client/inbox/queries";
import { dashboardCoreQueryOptions } from "../src/client/api";
import { fetchDashboardJson } from "../src/client/http";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";

const PAGE_BUILD = "dashboard-page0000.js";
const NEW_BUILD = "dashboard-next0000.js";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

const generatedAt = "2026-07-23T00:00:00.000Z";

function event(seq: number): ThreadReportEvent {
  return {
    createdAt: generatedAt,
    data: {
      type: "message_handled",
      messageId: `message-${seq}`,
    },
    seq,
  };
}

describe("dashboard client API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves stored web Message ids when deriving them in the browser", async () => {
    const threadId = "slack:C1:123";
    const idempotencyKey = "attempt-1";
    const storedId = `api-msg:${createHash("sha256")
      .update(`${threadId}\u0000${idempotencyKey}`)
      .digest("hex")
      .slice(0, 24)}`;
    expect(await webMessageId({ threadId, idempotencyKey })).toBe(storedId);
  });

  it("seeds core data from the page shell once, then reads the API", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["example.com"],
      mockConversations: true,
      auth: auth({ user: { email: "dev@example.com", emailVerified: true } }),
    });
    const html = await (
      await app.fetch(new Request("http://localhost/"))
    ).text();
    const bootstrap = embeddedBootstrap(html);
    expect(bootstrap).toBeDefined();
    const reads: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      reads.push(path);
      return app.fetch(new Request(`http://localhost${path}`, init));
    });
    const shellWindow: Record<string, unknown> = {
      __JUNIOR_DASHBOARD_BOOTSTRAP__: bootstrap,
      dispatchEvent: vi.fn(),
    };
    vi.stubGlobal("window", shellWindow);

    await expect(
      new QueryClient().fetchQuery(dashboardCoreQueryOptions()),
    ).resolves.toEqual(bootstrap);
    expect(reads).toEqual([]);
    expect(shellWindow).not.toHaveProperty("__JUNIOR_DASHBOARD_BOOTSTRAP__");

    await expect(
      new QueryClient().fetchQuery(dashboardCoreQueryOptions()),
    ).resolves.toEqual(bootstrap);
    expect(reads.sort()).toEqual(["/api/config", "/api/me"]);
  });

  it("restarts Google sign-in when product API auth expires", async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "unauthenticated" }, { status: 401 }),
      ),
    );
    vi.stubGlobal("window", {
      location: {
        assign,
        pathname: "/conversations",
        search: "?filter=recent",
      },
    });

    await expect(readThreadData("slack:C1:123")).rejects.toThrow(
      "/api/threads/slack%3AC1%3A123 returned 401",
    );
    expect(assign).toHaveBeenCalledWith(
      "/auth/login?next=%2Fconversations%3Ffilter%3Drecent",
    );
  });

  it("requests older events before the supplied cursor", async () => {
    const response = {
      events: [event(1)],
      eventHistory: { status: "available" as const },
      generatedAt,
    };
    const fetchMock = vi.fn(async () => Response.json(response));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      readThreadEvents("slack:C1:123", "history cursor"),
    ).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/threads/slack%3AC1%3A123/events?before=history+cursor",
      { credentials: "same-origin" },
    );
  });

  it("appends a poll's newer events to the cached detail", async () => {
    const threadId = "slack:C1:123";
    const detail = {
      threadId,
      kind: "thread" as const,
      cumulativeDurationMs: 1,
      displayTitle: "Active conversation",
      eventHistory: { status: "available" as const },
      events: [event(4), event(5)],
      generatedAt,
      isParticipant: true,
      lastProgressAt: generatedAt,
      lastSeenAt: generatedAt,
      mailbox: { threadId, generatedAt, messages: [] },
      startedAt: generatedAt,
      status: "working" as const,
      surface: "slack" as const,
      turnActive: true,
    };
    const fetchMock = vi.fn(async () =>
      Response.json({
        ...detail,
        appendCursor: "after-6",
        appended: true,
        events: [event(6)],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const next = await readThreadData(
      threadId,
      undefined,
      { ...detail, appendCursor: "after-5", previousCursor: "before-4" },
      { mailbox: true },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/threads/slack%3AC1%3A123?mailbox=true&after=after-5",
      expect.anything(),
    );
    expect(next.events.map((item) => item.seq)).toEqual([4, 5, 6]);
    expect(next).toMatchObject({
      appendCursor: "after-6",
      previousCursor: "before-4",
    });
    expect(next).not.toHaveProperty("appended");
  });

  it("rejects a history page whose cursor does not advance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          events: [],
          eventHistory: { status: "available" },
          generatedAt,
          previousCursor: "same-cursor",
        }),
      ),
    );

    await expect(
      readThreadEvents("slack:C1:123", "same-cursor"),
    ).rejects.toThrow("Thread history cursor did not advance");
  });

  it("revalidates detail without caching the mailbox or bypassing sign-in", async () => {
    let signedIn = true;
    const sessionAuth = auth({
      user: { email: "dev@example.com", emailVerified: true },
    });
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["example.com"],
      mockConversations: true,
      auth: {
        ...sessionAuth,
        getSession: (request) =>
          signedIn ? sessionAuth.getSession(request) : Promise.resolve(null),
      },
    });
    const reads: Array<[path: string, status: number]> = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const request = new Request(`http://localhost${path}`, init);
      const response = await app.fetch(request);
      reads.push([path, response.status]);
      return response;
    });
    const client = new QueryClient();
    const options = threadDetailQueryOptions(ARCHIVED_THREAD_ID);
    const detailPath = `/api/threads/${encodeURIComponent(ARCHIVED_THREAD_ID)}`;
    const inbox = inboxItemListQueryKey({ forViewer: true, sort: "waiting" });
    const otherInbox = inboxItemListQueryKey({ forViewer: true });
    const sideReads = [
      threadSideReadQueryKey(ARCHIVED_THREAD_ID, "agents"),
      threadSideReadQueryKey(ARCHIVED_THREAD_ID, "questions"),
      threadSideReadQueryKey(ARCHIVED_THREAD_ID, "memories"),
      inboxItemListQueryKey({ threadId: ARCHIVED_THREAD_ID }),
      inbox,
      [...INBOX_ITEMS_QUERY_KEY, "detail", "item-1"],
      inboxItemListQueryKey({ threadId: "slack:C1:other" }),
      otherInbox,
      [...INBOX_ITEMS_QUERY_KEY, "count"],
      [...INBOX_ITEMS_QUERY_KEY, "waiting-threads"],
    ];
    const listOf = (ownerId: string) => ({
      pageParams: [undefined],
      pages: [
        {
          items: [
            {
              owner: { id: ownerId, kind: "conversation" },
              rootThreadId: ownerId,
            },
          ],
        },
      ],
    });
    const sideReadsInvalidated = () =>
      sideReads.map((key) => client.getQueryState(key)?.isInvalidated);
    try {
      const first = await client.fetchQuery(options);
      for (const key of sideReads) client.setQueryData(key, {});
      client.setQueryData(inbox, listOf(ARCHIVED_THREAD_ID));
      client.setQueryData(otherInbox, listOf("slack:C1:other"));
      const second = await client.fetchQuery(options);
      expect(second.events).toBe(first.events);
      expect(sideReadsInvalidated()).toEqual([
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
      ]);
      expect(reads).toEqual([
        [`${detailPath}?mailbox=true`, 200],
        [`${detailPath}?mailbox=true`, 200],
      ]);
      expect(first.mailbox?.threadId).toBe(ARCHIVED_THREAD_ID);
      expect(second.mailbox).not.toBe(first.mailbox);

      setMockThreadArchived(ARCHIVED_THREAD_ID, false);
      const changed = await client.fetchQuery(options);
      expect(first.archivedAt).toBeTruthy();
      expect(changed.archivedAt).toBeUndefined();
      expect(changed.detailEtag).not.toBe(first.detailEtag);
      expect(reads.at(-1)).toEqual([`${detailPath}?mailbox=true`, 200]);
      expect(sideReadsInvalidated()).toEqual([
        true,
        true,
        false,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
      ]);

      signedIn = false;
      const denied = await app.fetch(
        new Request(`http://localhost${detailPath}`, {
          headers: {
            [THREAD_DETAIL_VERSION_HEADER]: changed.detailEtag!,
          },
        }),
      );
      expect(denied.status).toBe(401);
    } finally {
      client.clear();
      resetMockThreadViewerState();
    }
  });

  it("refreshes a Thread's memories only when a Turn starts or ends, or a capture arrives", () => {
    const client = new QueryClient();
    const memories = threadSideReadQueryKey("slack:C1:123", "memories");
    const questions = threadSideReadQueryKey("slack:C1:123", "questions");
    const capture = (seq: number) => ({
      seq,
      data: {
        type: "structured_event",
        namespace: "memory",
        name: "memories_captured",
      },
    });
    const reply = (seq: number) => ({ seq, data: { type: "reply_posted" } });
    const refreshed = (
      previous: Parameters<typeof refreshSideReadsOnChange>[2],
      next: Parameters<typeof refreshSideReadsOnChange>[3],
    ) => {
      client.setQueryData(memories, {});
      client.setQueryData(questions, {});
      refreshSideReadsOnChange(client, "slack:C1:123", previous, next);
      return [
        client.getQueryState(memories)?.isInvalidated,
        client.getQueryState(questions)?.isInvalidated,
      ];
    };
    try {
      expect(
        refreshed(
          { detailEtag: "1", events: [reply(1)], turnActive: true },
          { detailEtag: "2", events: [reply(1), reply(2)], turnActive: true },
        ),
      ).toEqual([false, true]);
      expect(
        refreshed(
          { detailEtag: "2", turnActive: false },
          { detailEtag: "3", turnActive: true },
        ),
      ).toEqual([true, true]);
      expect(
        refreshed(
          { detailEtag: "3", events: [reply(2)], turnActive: true },
          { detailEtag: "4", events: [reply(2)], turnActive: false },
        ),
      ).toEqual([true, true]);
      expect(
        refreshed(
          { detailEtag: "4", events: [reply(2)] },
          { detailEtag: "5", events: [reply(2), capture(3)] },
        ),
      ).toEqual([true, true]);
    } finally {
      client.clear();
    }
  });

  it("keeps polling a running Turn after a failed refresh, even when it needs input", () => {
    const options = threadDetailQueryOptions("slack:C1:123");
    const interval = options.refetchInterval;
    if (typeof interval !== "function") {
      throw new Error("Expected a dynamic polling interval");
    }
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions
    const query = {
      state: {
        data: {
          threadId: "slack:C1:123",
          cumulativeDurationMs: 1,
          displayTitle: "Active conversation",
          eventHistory: { status: "available" },
          events: [],
          generatedAt,
          isParticipant: true,
          lastProgressAt: generatedAt,
          lastSeenAt: generatedAt,
          startedAt: generatedAt,
          status: "needs_input",
          surface: "slack",
          turnActive: true,
        },
        error: new Error("temporary failure"),
      },
    } as unknown as Parameters<typeof interval>[0];

    expect(interval(query)).toBe(2_000);
  });

  it("detects a newer client build without false positives", () => {
    vi.stubGlobal("window", { __JUNIOR_DASHBOARD_BUILD__: PAGE_BUILD });
    expect(dashboardBuildDrift(NEW_BUILD)).toBe(true);
    expect(dashboardBuildDrift(PAGE_BUILD)).toBe(false);
    expect(dashboardBuildDrift()).toBe(false);
    vi.stubGlobal("window", {});
    expect(dashboardBuildDrift(NEW_BUILD)).toBe(false);
  });

  it("publishes the server version from dashboard responses", async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { events: [], eventHistory: { status: "available" }, generatedAt },
          { headers: { [DASHBOARD_BUILD_HEADER]: NEW_BUILD } },
        ),
      ),
    );

    await readThreadEvents("slack:C1:123", "history cursor");

    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
      detail: NEW_BUILD,
      type: "junior:dashboard-build",
    });
  });

  it("names version drift when a newer server sends unknown fields", async () => {
    const schema = z.object({ label: z.string() }).strict();
    const respond = (build: string) =>
      Response.json(
        { label: "PR", title: "New field" },
        { headers: { [DASHBOARD_BUILD_HEADER]: build } },
      );
    vi.stubGlobal("window", {
      __JUNIOR_DASHBOARD_BUILD__: PAGE_BUILD,
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond(NEW_BUILD)),
    );

    await expect(fetchDashboardJson(schema, "/api/x")).rejects.toThrow(
      DASHBOARD_BUILD_DRIFT_MESSAGE,
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond(PAGE_BUILD)),
    );

    await expect(fetchDashboardJson(schema, "/api/x")).rejects.toThrow(
      "Unrecognized key",
    );
  });

  it("does not redirect for non-auth product API failures", async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "forbidden" }, { status: 403 })),
    );
    vi.stubGlobal("window", {
      location: {
        assign,
        pathname: "/conversations",
        search: "",
      },
    });

    await expect(readThreadData("slack:C1:123")).rejects.toThrow(
      "/api/threads/slack%3AC1%3A123 returned 403",
    );
    expect(assign).not.toHaveBeenCalled();
  });
});
