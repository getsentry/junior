import { withRequestedMailbox } from "../harness";
import { NOW_MS } from "../../src/mock-reporting/fixtures";
import { holdTouch } from "./browserMenu";
import { openRow } from "./inbox-fixture";
import { scrollTranscriptUntil } from "./scroll-until";
import { expect, test } from "../test";
import {
  mockReadPositionThread,
  recordPageRequests,
} from "../read-position-fixture";
import { desktop, mobile, screenshot } from "../screenshot";

test.describe("new UI", () => {
  test("opens where the reader left off and reports what they read", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    const mock = await mockReadPositionThread(page, {
      eventCount: 60,
      lastReadSeq: 20,
    });
    const { reported } = mock;
    let releaseClient!: () => void;
    const clientHeld = new Promise<void>((resolve) => {
      releaseClient = resolve;
    });
    await page.route("**/_junior/dashboard/assets/*.js", async (route) => {
      await clientHeld;
      await route.fallback();
    });

    await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`, {
      waitUntil: "commit",
    });
    await expect
      .poll(() => mock.detailRequests)
      .toEqual(["?unreadPage=true&mailbox=true"]);
    releaseClient();
    const transcript = page.getByLabel("Thread transcript");
    const marker = transcript.getByRole("separator", { name: "New messages" });
    const firstUnread = transcript.getByText("Transcript message 21 ");
    const latest = transcript.getByText("Transcript message 59 ");
    await expect(marker).toBeInViewport();
    await expect(firstUnread).toBeInViewport();
    await expect(latest).not.toBeInViewport();
    expect(mock.detailRequests).toEqual(["?unreadPage=true&mailbox=true"]);
    await expect(
      transcript.getByRole("button", { name: "Catch me up" }),
    ).toHaveCount(0);
    await screenshot(page, "conversation-unread-marker", { view: "mobile" });

    expect(reported).toEqual([]);
    await transcript.hover();
    await page.mouse.wheel(0, 1);
    await expect.poll(() => reported.at(-1) ?? 0).toBeGreaterThan(20);
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expect(latest).toBeInViewport();
    await expect.poll(() => reported.at(-1)).toBe(59);
    expect(reported).toEqual([...reported].sort((left, right) => left - right));

    await page.goto(`${dashboard.baseURL}/settings`);
    await page.getByRole("radio", { name: /Latest message/ }).click();
    const detailRequestCount = mock.detailRequests.length;
    await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
    await expect(latest).toBeInViewport();
    await expect(marker).not.toBeInViewport();
    expect(mock.detailRequests.slice(detailRequestCount)).toEqual([
      "?mailbox=true",
    ]);
  });

  test("catches the reader up on several unread Turns", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    const mock = await mockReadPositionThread(page, {
      eventCount: 60,
      lastReadSeq: 20,
    });
    mock.turnEndSeqs = [40, 50];
    const requested: unknown[] = [];
    await page.route(
      `**/api/threads/${mock.threadId}/catch-up`,
      async (route) => {
        requested.push(route.request().postDataJSON());
        await route.fulfill({
          json: {
            needsYou: "Review the Safari fix on PR #12.",
            summary: "CI failed on Safari after you left. Junior pushed a fix.",
          },
        });
      },
    );

    await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
    const transcript = page.getByLabel("Thread transcript");
    const offer = transcript.getByRole("button", { name: "Catch me up" });
    await expect(offer).toHaveAccessibleName("Catch me up, 37 new messages");
    await offer.click();
    await expect(
      transcript.getByText("CI failed on Safari after you left."),
    ).toBeInViewport();
    await expect(
      transcript.getByText("Review the Safari fix on PR #12."),
    ).toBeVisible();
    await expect(
      transcript.getByRole("group", { name: "Catch-up" }),
    ).not.toContainText("Needs you");
    expect(requested).toEqual([{ afterSeq: 20, throughSeq: 59 }]);
    await screenshot(page, "conversation-catch-up", { view: "mobile" });

    await transcript
      .getByRole("group", { name: "Catch-up" })
      .getByRole("button", { name: "Jump to latest" })
      .click();
    await expect(
      transcript.getByText("Transcript message 59 "),
    ).toBeInViewport();
  });

  test.describe("opens at new messages after a cached reopen", () => {
    test.use({ controlTimers: true });
    test("opens at new messages after a cached reopen and keeps a quick exit", async ({
      page,
      dashboard,
    }) => {
      await page.setViewportSize(mobile);
      const mock = await mockReadPositionThread(page, {
        eventCount: 40,
        lastReadSeq: 39,
      });
      await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
      const transcript = page.getByLabel("Thread transcript");
      const marker = transcript.getByRole("separator", {
        name: "New messages",
      });
      await expect(
        transcript.getByText("Transcript message 39 "),
      ).toBeInViewport();
      await expect(marker).toHaveCount(0);

      await page.getByRole("link", { name: "Back to Threads" }).click();
      mock.eventCount = 120;
      mock.pagedDetail = true;
      let releaseDetail = () => {};
      mock.detailGate = new Promise((resolve) => {
        releaseDetail = resolve;
      });
      let releaseNewer = () => {};
      mock.newerGate = new Promise((resolve) => {
        releaseNewer = resolve;
      });
      const newerRequest = page.waitForRequest((request) =>
        request.url().includes("/events?around="),
      );
      const detailRequestCount = mock.detailRequests.length;
      await openRow(page.getByRole("link", { name: /Read position/ }).first());
      await expect(
        transcript.getByText("Transcript message 39 "),
      ).toBeVisible();
      await expect(marker).toHaveCount(0);
      releaseDetail();
      await newerRequest;
      expect(mock.detailRequests[detailRequestCount]).toBe(
        "?unreadPage=true&mailbox=true",
      );
      await expect(
        transcript.getByText("Transcript message 39 "),
      ).toBeVisible();
      await expect(transcript.getByText("Transcript message 119 ")).toHaveCount(
        0,
      );
      releaseNewer();
      await expect(marker).toBeInViewport();
      await expect(
        transcript.getByText("Transcript message 40 "),
      ).toBeInViewport();
      await expect(
        transcript.getByText("Transcript message 119 "),
      ).not.toBeInViewport();

      const reportCount = mock.reported.length;
      await transcript.hover();
      await page.mouse.wheel(0, 1);
      await transcript
        .getByText("Transcript message 52 ")
        .scrollIntoViewIfNeeded();
      await page.getByRole("link", { name: /^Back to / }).click();
      await expect
        .poll(() => mock.reported.slice(reportCount).at(-1) ?? 0)
        .toBeGreaterThanOrEqual(52);

      mock.eventCount = 200;
      mock.detailGate = new Promise((resolve) => {
        releaseDetail = resolve;
      });
      await openRow(page.getByRole("link", { name: /Read position/ }).first());
      await expect(
        transcript.getByText("Transcript message 119 "),
      ).toBeInViewport();
      const reportsBeforeHold = mock.reported.length;
      await page.clock.fastForward(1_000);
      expect(mock.reported.slice(reportsBeforeHold)).toEqual([]);
      await page.getByLabel("Continue this thread").focus();
      releaseDetail();
      await expect(
        transcript.getByText("Transcript message 199 "),
      ).toBeInViewport();
      await expect(marker).not.toBeInViewport();
      await expect(
        transcript.getByRole("button", { name: "Load newer events" }),
      ).toHaveCount(0);
    });
  });

  test.describe("opens from a prefetch", () => {
    test.use({ controlTimers: true });
    test("opens at new messages from a hover prefetch", async ({
      page,
      dashboard,
    }) => {
      await page.setViewportSize(desktop);
      const mock = await mockReadPositionThread(page, {
        eventCount: 120,
        lastReadSeq: 20,
      });
      mock.pagedDetail = true;
      mock.servesUnreadPage = true;
      const pageRequests = recordPageRequests(page);
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const row = page.getByRole("link", { name: /Read position/ }).first();

      await row.hover();
      await page.mouse.move(0, 0);
      await page.clock.fastForward(1_000);
      expect(mock.detailRequests).toEqual([]);

      await row.hover();
      await page.clock.fastForward(200);
      await expect
        .poll(() => mock.detailRequests)
        .toEqual(["?unreadPage=true&mailbox=true"]);

      await openRow(row);
      const transcript = page.getByLabel("Thread transcript");
      const marker = transcript.getByRole("separator", {
        name: "New messages",
      });
      await expect(marker).toBeInViewport();
      await expect(
        transcript.getByText("Transcript message 21 "),
      ).toBeInViewport();
      await expect(
        transcript.getByRole("button", { name: "Catch me up" }),
      ).toHaveAccessibleName("Catch me up, 20+ new messages");
      await expect.poll(() => mock.detailRequests.length).toBe(2);
      expect(mock.detailRequests[1]).toBe("?mailbox=true");
      expect(pageRequests.filter((query) => query.includes("around"))).toEqual(
        [],
      );
    });

    test.describe("on a touch phone", () => {
      test.use({ hasTouch: true });
      test("prefetches while a finger is on a row", async ({
        page,
        dashboard,
      }) => {
        await page.setViewportSize(mobile);
        const mock = await mockReadPositionThread(page, {
          eventCount: 120,
          lastReadSeq: 20,
        });
        mock.pagedDetail = true;
        mock.servesUnreadPage = true;
        await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
        const row = page.getByRole("link", { name: /Read position/ }).first();
        await expect(row).toBeVisible();
        await page.clock.pauseAt(NOW_MS + test.info().timeout);
        let touch: "cancelled" | "held" = "cancelled";
        const readsByTouch: string[] = [];
        page.on("request", (request) => {
          if (
            new URL(request.url()).pathname === `/api/threads/${mock.threadId}`
          ) {
            readsByTouch.push(touch);
          }
        });

        const cancel = await holdTouch(page, row, { x: 8, y: 8 });
        await cancel("touchCancel");
        await page.clock.runFor(1_000);
        await expect(row).toBeVisible();
        expect(readsByTouch).toEqual([]);
        touch = "held";

        const prefetched = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            `/api/threads/${mock.threadId}`,
        );
        const lift = await holdTouch(page, row, { x: 16, y: 16 });
        await page.clock.runFor(100);
        await prefetched;
        expect(readsByTouch).toEqual(["held"]);
        expect(mock.detailRequests).toEqual(["?unreadPage=true&mailbox=true"]);

        await page.clock.resume();
        await lift();
        await expect(
          page
            .getByLabel("Thread transcript")
            .getByRole("separator", { name: "New messages" }),
        ).toBeInViewport();
        await expect.poll(() => mock.detailRequests.length).toBe(2);
        expect(mock.detailRequests[1]).toBe("?mailbox=true");
      });
    });
  });

  test("opens at new messages after earlier pages were cached", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    const mock = await mockReadPositionThread(page, {
      eventCount: 80,
      lastReadSeq: 79,
    });
    mock.pagedDetail = true;
    const pageRequests = recordPageRequests(page);
    await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
    const transcript = page.getByLabel("Thread transcript");
    await expect(
      transcript.getByText("Transcript message 79 "),
    ).toBeInViewport();
    await scrollTranscriptUntil(
      transcript,
      transcript.getByText("Transcript message 0 "),
      "up",
    );

    await page.getByRole("link", { name: "Back to Threads" }).click();
    mock.eventCount = 200;
    mock.newerGateAfter = 80;
    let releaseNewer = () => {};
    mock.newerGate = new Promise((resolve) => {
      releaseNewer = resolve;
    });
    await openRow(page.getByRole("link", { name: /Read position/ }).first());
    const marker = transcript.getByRole("separator", { name: "New messages" });
    await expect(marker).toBeInViewport();
    await expect(
      transcript.getByRole("button", { name: "Load newer events" }),
    ).toBeAttached();
    await expect(transcript.getByText("Transcript message 199 ")).toHaveCount(
      0,
    );

    await page.setViewportSize(desktop);
    await page.getByLabel("Continue this thread").fill("Sent while behind");
    await page.getByRole("button", { name: "Send" }).click();
    const pending = page.getByLabel("Pending messages");
    await expect(pending.getByText("Sent while behind")).toBeVisible();
    await expect(
      transcript.getByText("Transcript message 199 "),
    ).toBeInViewport();
    await expect(
      transcript.getByRole("button", { name: "Load newer events" }),
    ).toHaveCount(0);
    await expect.poll(() => pageRequests).toContain("?before=160");
    expect(new Set(pageRequests).size).toBe(pageRequests.length);
    releaseNewer();
    await mock.pageReadsLanded();
  });

  test("jumps to the latest page without the newer pages", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    const mock = await mockReadPositionThread(page, {
      eventCount: 200,
      lastReadSeq: 20,
    });
    mock.pagedDetail = true;
    mock.newerGateAfter = 21;
    let releaseNewer = () => {};
    mock.newerGate = new Promise((resolve) => {
      releaseNewer = resolve;
    });
    const pageRequests = recordPageRequests(page);
    await page.goto(`${dashboard.baseURL}/conversations/${mock.threadId}`);
    const transcript = page.getByLabel("Thread transcript");
    await expect(
      transcript.getByRole("separator", { name: "New messages" }),
    ).toBeInViewport();

    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      transcript.getByText("Loading newer messages…"),
    ).toBeAttached();
    const jump = page.getByRole("button", { name: "Jump to latest" });
    await jump.click();
    await expect(
      transcript.getByText("Transcript message 199 "),
    ).toBeInViewport();
    await expect(jump).toHaveCount(0);
    await expect(
      transcript.getByRole("button", { name: "Load newer events" }),
    ).toHaveCount(0);
    expect(pageRequests).toEqual([
      "?around=20&limit=300",
      "?after=40&limit=119",
    ]);

    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(
      transcript.getByText("Transcript message 159 "),
    ).toBeAttached();
    expect(pageRequests.slice(2)).toEqual(["?before=160"]);
    releaseNewer();
    await mock.pageReadsLanded();
  });

  test("opens far behind at the read position and loads newer pages after it", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(mobile);
    const generatedAt = "2026-08-07T11:00:00.000Z";
    const threadId = "far-behind";
    const conversation = {
      threadId,
      cumulativeDurationMs: 1_000,
      displayTitle: "Far behind",
      isParticipant: true,
      kind: "thread",
      lastProgressAt: generatedAt,
      lastSeenAt: generatedAt,
      startedAt: generatedAt,
      status: "working",
      turnActive: true,
      surface: "internal",
    };
    let latestSeq = 139;
    const events = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => {
        const seq = from + index;
        return {
          createdAt: new Date(
            Date.parse(generatedAt) + seq * 1_000,
          ).toISOString(),
          data: {
            type: "message",
            messageId: `message-${seq}`,
            role: seq % 2 === 0 ? "user" : "assistant",
            text: `Transcript message ${seq} with enough content to occupy a visible row.`,
          },
          seq,
        };
      });
    const aroundPage = (seq: number) => ({
      eventHistory: { status: "available" },
      events: events(seq - 19, seq + 20),
      generatedAt,
      previousCursor: String(seq - 19),
      nextCursor: String(seq + 20),
    });
    const cursors: string[] = [];
    let releaseNewerPage = () => {};
    const newerPageGate = new Promise<void>((resolve) => {
      releaseNewerPage = resolve;
    });

    await page.route(
      (url) => url.pathname === "/api/threads",
      async (route) => {
        if (new URL(route.request().url()).pathname !== "/api/threads") {
          await route.fallback();
          return;
        }
        await route.fulfill({
          json: {
            threads: [conversation],
            generatedAt,
            source: "conversation_index",
          },
        });
      },
    );
    await page.route(`**/api/threads/${threadId}/events?*`, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const after = query.get("after");
      const around = query.get("around");
      const before = query.get("before");
      cursors.push(
        after
          ? `after-${after}`
          : around
            ? `around-${around}`
            : `before-${before}`,
      );
      if (around) {
        await route.fulfill({ json: aroundPage(Number(around)) });
        return;
      }
      if (after) {
        const from = Number(after) + 1;
        const to = Math.min(from + 39, latestSeq);
        if (from > 21) await newerPageGate;
        await route.fulfill({
          json: {
            eventHistory: { status: "available" },
            events: events(from, to),
            generatedAt,
            previousCursor: String(from),
            ...(to < latestSeq ? { nextCursor: String(to) } : undefined),
          },
        });
        return;
      }
      const to = Number(before) - 1;
      const from = Math.max(0, to - 39);
      await route.fulfill({
        json: {
          eventHistory: { status: "available" },
          events: events(from, to),
          generatedAt,
          ...(from > 0 ? { previousCursor: String(from) } : undefined),
        },
      });
    });
    const detailRequests: string[] = [];
    let detailServed = () => {};
    const firstDetail = new Promise<void>((resolve) => {
      detailServed = resolve;
    });
    await page.route("**/api/config", async (route) => {
      await firstDetail;
      await route.fallback();
    });
    await page.route(
      (url) => url.pathname === `/api/threads/${threadId}`,
      async (route) => {
        const { search } = new URL(route.request().url());
        detailRequests.push(search);
        const unreadPage = search.includes("unreadPage");
        await route.fulfill({
          json: withRequestedMailbox(route, {
            ...conversation,
            eventHistory: { status: "available" },
            events: events(latestSeq - 39, latestSeq),
            generatedAt,
            previousCursor: String(latestSeq - 39),
            readPosition: { lastReadSeq: 20 },
            unreadCursor: "20",
            ...(unreadPage ? { unreadPage: aroundPage(20) } : undefined),
          }),
        });
        detailServed();
      },
    );

    await page.goto(`${dashboard.baseURL}/conversations/${threadId}`);
    const transcript = page.getByLabel("Thread transcript");
    const marker = transcript.getByRole("separator", { name: "New messages" });
    const firstUnread = transcript.getByText("Transcript message 21 ");
    await expect(marker).toBeInViewport();
    await expect(firstUnread).toBeInViewport();
    expect(detailRequests[0]).toBe("?unreadPage=true&mailbox=true");

    await expect(transcript.getByText("Show newer messages")).toBeAttached();
    await expect(
      transcript.getByText(`Transcript message ${latestSeq} `),
    ).toHaveCount(0);
    expect(cursors).toEqual([]);

    await transcript.evaluate((element) => {
      element.scrollTop = 1_000;
    });
    await expect(
      transcript.getByText("Transcript message 1 with", { exact: false }),
    ).toBeAttached();
    await expect(transcript.getByText("Transcript message 0 ")).toHaveCount(0);

    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      transcript.getByText("Loading newer messages…"),
    ).toBeAttached();
    releaseNewerPage();
    await expect(
      transcript.getByText("Transcript message 41 "),
    ).toBeInViewport();
    await expect(transcript.getByText("Show newer messages")).toBeAttached();
    expect(cursors).toEqual(["after-40"]);
    await scrollTranscriptUntil(
      transcript,
      transcript.getByText(`Transcript message ${latestSeq} `),
      "down",
    );
    await expect(transcript.getByText("Show newer messages")).toHaveCount(0);
    await expect(marker).toHaveCount(1);
    expect(cursors).not.toContain("before-100");

    latestSeq = 141;
    await expect(
      transcript.getByText("Transcript message 141 "),
    ).toBeAttached();
    await scrollTranscriptUntil(
      transcript,
      transcript.getByText("Transcript message 101 "),
      "up",
    );
    await scrollTranscriptUntil(
      transcript,
      transcript.getByText("Transcript message 141 "),
      "down",
    );
    await expect(transcript.getByText("Loading newer messages…")).toHaveCount(
      0,
    );
    expect(cursors).not.toContain("after-100");
    expect(detailRequests.length).toBeGreaterThan(1);
    expect(detailRequests.slice(1)).not.toContain(
      "?unreadPage=true&mailbox=true",
    );

    latestSeq = 201;
    await expect(
      transcript.getByText("Transcript message 201 "),
    ).toBeInViewport();
    await expect(transcript.getByText("Show newer messages")).toHaveCount(0);
    const shown = await transcript.evaluate((element) => [
      ...new Set(
        [
          ...(element.textContent ?? "").matchAll(/Transcript message (\d+) /g),
        ].map((match) => Number(match[1])),
      ),
    ]);
    expect(shown.at(-1)! - shown[0]! + 1).toBe(shown.length);
  });
});
