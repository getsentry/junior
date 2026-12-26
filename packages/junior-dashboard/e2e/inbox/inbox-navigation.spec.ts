import type { Page } from "@playwright/test";
import {
  audit,
  expandRow,
  mockInboxItems,
  openRow,
  rollout,
  rowHead,
} from "./inbox-fixture";
import { screenshot } from "../screenshot";
import { expect, test } from "../test";
import { pickOption } from "../pick-option";
import { mockThreadDetail, mockFeedPage } from "../mock-reports";
import { scrollListUntil } from "./scroll-until";

test.describe("new UI", () => {
  const checkout = "Investigate checkout latency";

  async function setDetails(page: Page, open: boolean) {
    const close = page.getByRole("button", {
      name: "Close thread details",
    });
    const toggle = page.getByRole("button", {
      exact: true,
      name: "Thread details",
    });
    await expect(close.or(toggle)).toBeVisible();
    if ((await close.isVisible()) !== open)
      await (open ? toggle : close).click();
    await expect(open ? close : toggle).toBeVisible();
  }

  async function steady(read: () => Promise<number | string>) {
    let last: number | string | undefined;
    await expect
      .poll(async () => {
        const now = await read();
        const same = now === last;
        last = now;
        return same;
      })
      .toBe(true);
  }

  test("a row opens its Conversation, and Back or Esc restores the list", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    await page.setViewportSize({ height: 560, width: 1440 });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = page.getByRole("region", { name: "Threads" });
    const scroller = list.locator(".overflow-y-auto").first();
    const head = rowHead(list, checkout);
    await expandRow(head);
    const opened = head.locator("xpath=ancestor::*[@data-inbox-row][1]");
    await steady(() =>
      opened.evaluate((node) => (node as HTMLElement).offsetHeight),
    );
    const triage = list.getByRole("link", { name: /^Checkout latency triage/ });
    await triage.scrollIntoViewIfNeeded();
    await triage.hover();
    const row = triage.locator("xpath=ancestor::*[@data-inbox-row][1]");
    const open = row.getByRole("link", { name: "Open thread" }).first();
    await open.scrollIntoViewIfNeeded();
    const target = await row.elementHandle();
    await steady(() =>
      scroller.evaluate(
        (node, card) =>
          `${node.scrollTop}:${(card as HTMLElement).offsetHeight}`,
        target,
      ),
    );
    const top = await scroller.evaluate((node) => node.scrollTop);
    expect(top).toBeGreaterThan(0);
    await open.click();
    await expect(page).toHaveURL(/\/conversations\/slack%3ACQA123/);
    const back = page.getByRole("link", { name: "Back to Threads" });
    await expect(back).toBeVisible();
    await screenshot(page, "inbox-conversation-open", {
      lightTheme: true,
      view: "desktop",
    });

    await back.click();
    await expect(page).toHaveURL(/\/inbox\?view=conversations$/);
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBe(top);
    await expect(
      page.getByRole("region", { name: `${checkout}: asks` }),
    ).toBeVisible();

    await openRow(triage);
    await expect(page).toHaveURL(/\/conversations\//);
    await setDetails(page, false);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/inbox\?view=conversations$/);
  });

  test("the first Esc closes Details, and the second goes back", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    await page.goto(`${dashboard.baseURL}/inbox`);
    await openRow(
      page
        .getByRole("region", { name: "To do" })
        .locator("li[data-inbox-stack]")
        .filter({ hasText: "Investigate checkout latency" })
        .locator("li[data-inbox-row] [data-inbox-head]")
        .first(),
    );
    await setDetails(page, true);
    await page.locator("body").focus();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { exact: true, name: "Thread details" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/conversations\//);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
  });

  test("+ opens a new Conversation in the main area", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    await page.goto(`${dashboard.baseURL}/inbox`);
    await page.getByRole("button", { name: "New thread" }).click();
    await expect(page).toHaveURL(/\/conversations\/new$/);
    await expect(
      page.getByRole("heading", { name: "What do you need?" }),
    ).toBeVisible();
    await expect(page.getByLabel("Start a thread")).toBeFocused();
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link", {
        name: /^Inbox/,
      }),
    ).toHaveAttribute("aria-current", "page");
    await screenshot(page, "inbox-new-conversation", { lightTheme: true });
    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
  });

  test("the list loads older Conversations as it scrolls", async ({
    dashboard,
    page,
  }) => {
    let releaseFeed!: () => void;
    const feedReleased = new Promise<void>((resolve) => {
      releaseFeed = resolve;
    });
    let firstPage = 0;
    let olderPage = 0;
    await page.route(/\/api\/threads(\?.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("cursor") === "older") {
        olderPage += 1;
        const feed = await mockFeedPage(
          route,
          new URL(url.origin + url.pathname),
        );
        const template = feed.threads.at(-1);
        return route.fulfill({
          json: {
            ...feed,
            threads: [
              {
                ...template,
                threadId: "slack:COLD:1700000000.000100",
                displayTitle: "An older conversation",
                lastProgressAt: "2026-06-01T09:00:00.000Z",
                lastSeenAt: "2026-06-01T09:00:00.000Z",
                startedAt: "2026-06-01T09:00:00.000Z",
              },
            ],
            nextCursor: undefined,
          },
        });
      }
      firstPage += 1;
      await feedReleased;
      return route.fulfill({
        json: { ...(await mockFeedPage(route)), nextCursor: "older" },
      });
    });
    await mockInboxItems(page);
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = page.getByRole("region", { name: "Threads" });
    await expect(list.getByText("Loading", { exact: true })).toBeAttached();
    releaseFeed();
    const older = page.getByRole("link", { name: /An older conversation/ });
    await expect(older).toHaveCount(0);
    expect(olderPage).toBe(0);
    await scrollListUntil(
      () =>
        list
          .locator(".overflow-y-auto")
          .first()
          .evaluate((node) => {
            node.scrollTop = node.scrollHeight;
          }),
      list.getByRole("link"),
      older,
    );
    expect(olderPage).toBe(1);
    expect(firstPage).toBeGreaterThan(0);

    const scroller = list.locator(".overflow-y-auto").first();
    const scrollTop = await scroller.evaluate((node) => node.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);
    const primary = page.getByRole("navigation", { name: "Primary" });
    await primary.getByRole("link", { name: /^Automations/ }).click();
    await expect(page).toHaveURL(/\/automations/);
    await page.goBack();
    await expect(page).toHaveURL(/\/inbox\?view=conversations$/);
    await expect(older).toBeVisible();
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(scrollTop);
  });

  test("a link to an ask or a sibling that waits on someone else keeps a linked row", async ({
    dashboard,
    page,
  }) => {
    const other = {
      ...rollout,
      owner: { id: "slack:COTHER:1770000000.000100", kind: "conversation" },
      rootThreadId: "slack:COTHER:1770000000.000100",
      assignees: [],
      canAct: false,
      canAnswer: false,
      id: "item-other",
      title: "Pick the rollout window",
    };
    const kept = { ...rollout, createdAt: "2026-08-06T09:00:00.000Z" };
    const sibling = {
      ...kept,
      assignees: [],
      canAct: false,
      canAnswer: false,
      createdAt: "2026-08-05T09:00:00.000Z",
      id: "item-sibling",
      title: "Confirm the rollout owner",
    };
    await mockInboxItems(page, {
      open: [audit, kept, other, sibling],
      pageSize: 1,
    });
    await page.route("**/api/inbox-items?**", (route) =>
      new URL(route.request().url()).searchParams.has("cursor")
        ? route.abort()
        : route.fallback(),
    );
    await page.goto(`${dashboard.baseURL}/inbox?item=${kept.id}`);
    const row = page.locator(`li[data-inbox-row="todo:${kept.id}"]`);
    await expect(row).toHaveAttribute("data-expanded", "true");
    await expect
      .poll(() => new URL(page.url()).searchParams.has("item"))
      .toBe(false);
    await page.keyboard.press("Escape");
    await expect(row).not.toHaveAttribute("data-expanded", "true");

    await page.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/inbox?item=${other.id}`);
    await expect
      .poll(() => new URL(page.url()).searchParams.has("item"))
      .toBe(false);
    await expect(row).toHaveCount(1);
    await expect(page.getByText(other.title)).toHaveCount(0);

    await page.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/inbox?item=${sibling.id}`);
    await expect
      .poll(() => new URL(page.url()).searchParams.has("item"))
      .toBe(false);
    await expect(row).toHaveCount(1);
    await expect(page.getByText(sibling.title)).toHaveCount(0);
  });

  test("a sibling link joins a kept item's stack once a page loads it", async ({
    dashboard,
    page,
  }) => {
    const kept = { ...rollout, createdAt: "2026-08-06T09:00:00.000Z" };
    const sibling = {
      ...kept,
      assignees: [],
      canAct: false,
      canAnswer: false,
      createdAt: "2026-08-05T09:00:00.000Z",
      id: "item-sibling",
      title: "Pick the rollout window",
    };
    await mockInboxItems(page, { open: [audit, kept, sibling], pageSize: 1 });
    let releaseKeptPage = () => {};
    const keptPageHeld = new Promise<void>((resolve) => {
      releaseKeptPage = resolve;
    });
    await page.route("**/api/inbox-items?**", async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      if (cursor === "2") return route.abort();
      if (cursor === "1") await keptPageHeld;
      return route.fallback();
    });
    await page.goto(`${dashboard.baseURL}/inbox?item=${kept.id}`);
    const keptRow = page.locator(`li[data-inbox-row="todo:${kept.id}"]`);
    await expect(keptRow).toHaveAttribute("data-expanded", "true");
    await expect
      .poll(() => new URL(page.url()).searchParams.has("item"))
      .toBe(false);
    const keptPage = page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get("cursor") === "1",
    );
    releaseKeptPage();
    await keptPage;
    await page.keyboard.press("Escape");
    await expect(keptRow).not.toHaveAttribute("data-expanded", "true");

    await page.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/inbox?item=${sibling.id}`);
    await expect(
      page.locator(`li[data-inbox-row="todo:${sibling.id}"]`),
    ).toHaveAttribute("data-expanded", "true");
  });

  test("an item link and the Inbox tab share one place", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    await page.setViewportSize({ height: 560, width: 1440 });
    await page.goto(`${dashboard.baseURL}/inbox?view=inbox&item=${rollout.id}`);
    await expect(page).toHaveURL(/\/inbox\?view=inbox$/);
    const asks = page.getByRole("region", { name: `${checkout}: asks` });
    await expect(asks).toContainText(rollout.request.question);
    const scroller = page
      .getByRole("region", { name: "Inbox" })
      .locator(".overflow-y-auto")
      .first();
    await scroller.evaluate((node) => (node.scrollTop = 120));
    const top = await scroller.evaluate((node) => node.scrollTop);
    expect(top).toBeGreaterThan(0);

    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: /^Inbox/ })
      .click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await expect(asks).toContainText(rollout.request.question);
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBe(top);
  });

  test("a linked item past the loaded page stays after a tab switch", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page, { open: [audit, rollout], pageSize: 1 });
    await page.goto(`${dashboard.baseURL}/inbox?view=inbox&item=${rollout.id}`);
    const linkedRow = page.locator(`li[data-inbox-row="todo:${rollout.id}"]`);
    await expect(linkedRow).toHaveAttribute("data-expanded", "true");

    const primary = page.getByRole("navigation", { name: "Primary" });
    await primary.getByRole("link", { name: /^Automations/ }).click();
    await expect(page).toHaveURL(/\/automations/);
    await primary.getByRole("link", { name: /^Inbox/ }).click();
    await expect(page).toHaveURL(/\/inbox(\?view=inbox)?$/);
    await expect(linkedRow).toHaveAttribute("data-expanded", "true");
  });

  test("an item link past the shown rows opens its row in view", async ({
    dashboard,
    page,
  }) => {
    await page.route(/\/api\/threads(\?.*)?$/, async (route) => {
      const feed = await mockFeedPage(route);
      const linked = feed.threads.find(
        (conversation: { threadId: string }) =>
          conversation.threadId === rollout.owner.id,
      );
      const newer = Array.from({ length: 40 }, (_, index) => ({
        ...linked,
        threadId: `slack:CNEWER:${1770000000 + index}.000100`,
        displayTitle: `Newer conversation ${index + 1}`,
        pinnedAt: null,
        status: "done",
      }));
      return route.fulfill({
        json: {
          ...feed,
          threads: [
            ...newer,
            {
              ...linked,
              lastMessageAt: "2026-06-01T09:00:00.000Z",
              lastProgressAt: "2026-06-01T09:00:00.000Z",
              pinnedAt: null,
            },
          ],
          nextCursor: undefined,
        },
      });
    });
    await mockInboxItems(page, { open: [rollout] });
    await page.goto(
      `${dashboard.baseURL}/inbox?view=conversations&item=${rollout.id}`,
    );
    const asks = page.getByRole("region", { name: `${checkout}: asks` });
    await expect(asks).toContainText(rollout.title);
    await expect(asks).toBeInViewport();
    await expect(page).toHaveURL(/\/inbox\?view=conversations$/);
  });

  test("a failed page still lets another list show its loaded rows", async ({
    dashboard,
    page,
  }) => {
    const older = Array.from({ length: 40 }, (_, index) => index + 1);
    let oldestAttempts = 0;
    await page.route(/\/api\/threads(\?.*)?$/, async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get("cursor");
      if (cursor === "oldest") {
        oldestAttempts += 1;
        if (oldestAttempts === 1) {
          return route.fulfill({ json: { error: "Failed" }, status: 500 });
        }
      }
      if (cursor) {
        const feed = await mockFeedPage(
          route,
          new URL(url.origin + url.pathname),
        );
        const template = feed.threads.at(-1);
        const row = (id: string, title: string, day: number) => ({
          ...template,
          threadId: `slack:COLD:${id}`,
          displayTitle: title,
          lastProgressAt: `2026-06-${String(day).padStart(2, "0")}T09:00:00.000Z`,
          lastSeenAt: `2026-06-${String(day).padStart(2, "0")}T09:00:00.000Z`,
          pinnedAt: undefined,
          startedAt: `2026-06-${String(day).padStart(2, "0")}T09:00:00.000Z`,
          status: "done",
        });
        return route.fulfill({
          json:
            cursor === "older"
              ? {
                  ...feed,
                  threads: older.map((index) =>
                    row(String(index), `Older conversation ${index}`, 28),
                  ),
                  nextCursor: "oldest",
                }
              : {
                  ...feed,
                  threads: [row("oldest", "The oldest conversation", 1)],
                  nextCursor: undefined,
                },
        });
      }
      return route.fulfill({
        json: { ...(await mockFeedPage(route)), nextCursor: "older" },
      });
    });
    await mockInboxItems(page);
    const retry = page.getByRole("button", { name: "Try again" });
    const threadRows = page
      .getByRole("region", { name: "Threads" })
      .getByRole("link");
    const scrollToEnd = (name: string) =>
      page
        .getByRole("region", { name })
        .locator(".overflow-y-auto")
        .first()
        .evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });

    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await scrollListUntil(() => scrollToEnd("Threads"), threadRows, retry);
    expect(oldestAttempts).toBe(1);

    const nav = page.getByRole("navigation", { name: "Primary" });
    await nav.getByRole("link", { name: /^Inbox\b/ }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await expect(page.getByRole("region", { name: "To do" })).toBeVisible();
    await scrollToEnd("Inbox");
    await expect(retry).toHaveCount(0);
    expect(oldestAttempts).toBe(1);

    await nav.getByRole("link", { name: /^Threads\b/ }).click();
    await scrollListUntil(() => scrollToEnd("Threads"), threadRows, retry);
    await retry.click();
    await expect(
      page.getByRole("link", { name: /The oldest conversation/ }),
    ).toBeVisible();
    await expect(retry).toHaveCount(0);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { height: 844, width: 390 } });

    test("entries, then a list, then a Conversation, each with Back", async ({
      dashboard,
      page,
    }) => {
      await mockInboxItems(page);
      await page.goto(`${dashboard.baseURL}/inbox`);
      const entries = page.getByRole("navigation", { name: "Primary" });
      await expect(entries.getByRole("link", { name: /^Inbox/ })).toBeVisible();
      await screenshot(page, "inbox-phone-entries", { lightTheme: true });

      await entries.getByRole("link", { name: /^Inbox/ }).click();
      await expect(page).toHaveURL(/\/inbox\?view=inbox$/);
      const todo = page.getByRole("region", { name: "To do" });
      await expect(
        todo.getByRole("link", { name: new RegExp(checkout) }),
      ).toBeVisible();
      await screenshot(page, "inbox-phone-list", { lightTheme: true });

      await rowHead(todo, rollout.title).click();
      const asks = page.getByRole("region", { name: `${checkout}: asks` });
      await expect(asks).toContainText(rollout.request.question);
      await asks.getByRole("link", { name: "Open thread" }).click();
      await expect(page).toHaveURL(/\/conversations\//);
      await page.getByRole("link", { name: "Back to Inbox" }).click();
      await expect(page).toHaveURL(/\/inbox\?view=inbox$/);
    });
  });

  test.describe("on a phone, from the entries", () => {
    test.use({ viewport: { height: 844, width: 390 } });

    test("Back from In flight returns to the entries", async ({
      dashboard,
      page,
    }) => {
      await mockInboxItems(page);
      await page.goto(`${dashboard.baseURL}/inbox`);
      const entries = page.getByRole("navigation", { name: "Primary" });
      await entries.getByRole("link", { name: /^Snoozed/ }).click();
      await expect(page).toHaveURL(/\/inbox\?view=snoozed$/);
      await page
        .getByRole("link", { name: "Back to the Inbox entries" })
        .click();
      await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);

      await page
        .getByRole("list", { name: "In flight" })
        .getByRole("link")
        .first()
        .click();
      await expect(page).toHaveURL(/\/conversations\//);
      await page.getByRole("link", { name: /^Back to / }).click();
      await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    });
  });

  test.describe("on a touch phone", () => {
    test.use({ hasTouch: true, viewport: { height: 844, width: 390 } });

    test("+ focuses the composer each time, and Back into it does not", async ({
      dashboard,
      page,
    }) => {
      await mockInboxItems(page);
      await page.goto(`${dashboard.baseURL}/conversations/new`);
      const composer = page.getByLabel("Start a thread");
      await expect(composer).toBeFocused();

      await page.goto(`${dashboard.baseURL}/inbox?view=inbox`);
      await page.getByRole("button", { name: "New thread" }).click();
      await expect(page).toHaveURL(/\/conversations\/new$/);
      await expect(composer).toBeFocused();

      await page.getByRole("link", { name: "Back to Inbox" }).click();
      await page.goBack();
      await expect(composer).toBeVisible();
      await expect(composer).not.toBeFocused();

      await page.getByRole("link", { name: "Back to Inbox" }).click();
      await page.getByRole("button", { name: "New thread" }).click();
      await expect(composer).toBeFocused();
      await page.goto(`${dashboard.baseURL}/settings`);
      await page.keyboard.press("ControlOrMeta+k");
      await pickOption(
        page
          .getByRole("dialog", { name: "Go to thread" })
          .getByRole("option", { name: "New thread" }),
      );
      await expect(page).toHaveURL(/\/conversations\/new$/);
      await expect(composer).toBeFocused();
    });
  });

  test("a click or Enter on a row opens its Conversation, and a pill expands it", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page, { open: [rollout] });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = page.getByRole("region", { name: "Threads" });
    const head = rowHead(list, checkout);
    const row = head.locator("xpath=ancestor::*[@data-inbox-row][1]");
    const asks = page.getByRole("region", { name: `${checkout}: asks` });

    await expect(head).not.toHaveAttribute("aria-expanded");
    await head.click();
    await expect(page).toHaveURL(/\/conversations\//);
    await page.goBack();
    await head.press("Enter");
    await expect(page).toHaveURL(/\/conversations\//);
    await page.goBack();
    await row.locator('[data-inbox-slot="dot"]').click();
    await expect(page).toHaveURL(/\/conversations\//);
    await page.goBack();
    await expect(row).not.toHaveAttribute("data-expanded");

    const [tab] = await Promise.all([
      page.context().waitForEvent("page"),
      head.click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await expect(tab).toHaveURL(/\/conversations\//);
    await tab.close();
    const [middle] = await Promise.all([
      page.context().waitForEvent("page"),
      row.locator('[data-inbox-slot="dot"]').click({ button: "middle" }),
    ]);
    await expect(middle).toHaveURL(/\/conversations\//);
    await middle.close();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );

    await expandRow(head);
    await expect(asks).toBeVisible();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await asks.getByRole("link", { name: "Open thread" }).click();
    await expect(page).toHaveURL(/\/conversations\//);
    await page.goBack();
    await openRow(head);
    await expect(page).toHaveURL(/\/conversations\//);
  });

  test("Open conversation shows the row's ask, far back in the transcript", async ({
    dashboard,
    page,
  }) => {
    const threadId = "internal:question-qa";
    const ask = "Approve the payments-v42 rollout";
    await page.route(
      (url) => url.pathname === `/api/threads/${encodeURIComponent(threadId)}`,
      async (route) => {
        const report = await mockThreadDetail(route);
        const last = report.events.at(-1)!;
        const later = Array.from({ length: 40 }, (_, index) => ({
          createdAt: last.createdAt,
          data: {
            messageId: `qa-later-${index}`,
            role: "assistant",
            text: `Canary check ${index + 1}. ${"Error rate and latency hold steady across every region. ".repeat(6)}`,
            type: "message",
          },
          seq: last.seq + 1 + index,
        }));
        await route.fulfill({
          json: {
            ...report,
            events: [...report.events, ...later],
            lastSeenAt: last.createdAt,
          },
        });
      },
    );
    await page.addInitScript(() => {
      const marks = { count: 0 };
      Object.assign(window, { askMarks: marks });
      new MutationObserver((changes) => {
        marks.count += changes.filter((change) =>
          (change.target as Element).hasAttribute("data-highlighted"),
        ).length;
      }).observe(document, {
        attributeFilter: ["data-highlighted"],
        subtree: true,
      });
    });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const row = page
      .getByRole("region", { name: "To do" })
      .locator("[data-inbox-row]")
      .filter({ hasText: "Roll out payments-v42" })
      .first();
    await openRow(row.locator("[data-inbox-head]").first());
    await expect(page).toHaveURL(
      new RegExp(`/conversations/${encodeURIComponent(threadId)}$`),
    );
    const record = page
      .getByLabel("Thread transcript")
      .locator("[data-inbox-item-ask]")
      .filter({ hasText: ask });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { askMarks?: { count: number } }).askMarks
              ?.count ?? 0,
        ),
      )
      .toBeGreaterThan(0);
    await expect(record).toBeInViewport();
  });
});
