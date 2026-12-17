import { anyStatus } from "./inbox-fixture";
import type { Locator, Page, Request } from "@playwright/test";
import { NOW_MS } from "../../src/mock-reporting/fixtures";
import { screenshot } from "../screenshot";
import { expect, test } from "../test";
import { waitForOutlineRead } from "../harness";

test.describe("new UI", () => {
  const ROOT_ID = "internal:dashboard-qa";
  const THREAD_ID = "junior:internal:dashboard-qa:thread";
  const NESTED_THREAD_ID = "junior:internal:dashboard-qa:thread:nested";
  const TASK_ID = "junior:internal:dashboard-qa:advisor-plan";
  const ARCHIVED_THREAD_ID = "junior:internal:dashboard-qa:archived-thread";

  const LONG_TASK_TITLE =
    "Check that the composer, its queued messages, and Send all fit on a 320px phone";

  async function routeWorkingAgents(page: Page) {
    const at = (msAgo: number) => new Date(NOW_MS - msAgo).toISOString();
    const child = {
      archivedAt: null,
      cumulativeDurationMs: 0,
      kind: "task",
      status: "working",
      treeState: "working",
      updatedAt: at(0),
      watching: false,
    };
    await page.route(
      `**/api/threads/${encodeURIComponent(THREAD_ID)}/agents`,
      (route) =>
        route.fulfill({
          json: {
            agents: [
              {
                ...child,
                name: "reviewer",
                threadId: "junior:internal:dashboard-qa:advisor-review",
                title: LONG_TASK_TITLE,
                workingSince: at(43_000),
              },
              {
                ...child,
                kind: "thread",
                threadId: NESTED_THREAD_ID,
                title: "Recheck pin order in Safari",
                workingSince: at(916_000),
              },
              {
                ...child,
                lastResult: "done",
                status: "idle",
                threadId: TASK_ID,
                title: "Review the dashboard plan",
              },
              {
                ...child,
                lastResult: "done",
                status: "done",
                threadId: ARCHIVED_THREAD_ID,
                title: "Compare sidebar badges",
                treeState: "done",
              },
            ],
            threadId: THREAD_ID,
          },
        }),
    );
  }

  function conversationsList(page: Page) {
    return page.getByRole("region", { exact: true, name: "Threads" });
  }

  async function openConversations(page: Page) {
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { exact: true, name: "Threads" })
      .click();
  }

  test("shows Threads under their parent and in details", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = conversationsList(page);
    await expect(
      list.getByRole("link", { name: /Compare sidebar badges/ }),
    ).toHaveCount(0);

    const threadRow = list.getByRole("link", {
      name: /Check pinned row order/,
    });
    await expect(threadRow).toBeVisible();
    const rowNames = await list.getByRole("link").allTextContents();
    const parentIndex = rowNames.findIndex((name) =>
      name.includes("Check pinned row order"),
    );
    expect(parentIndex).toBeGreaterThan(-1);
    expect(rowNames[parentIndex + 1]).toContain("Recheck pin order in Safari");

    await threadRow.click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    const details = page.getByRole("complementary", {
      name: "Thread details",
      exact: true,
    });
    await details
      .getByRole("link", { name: "Dashboard QA edge cases" })
      .click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(ROOT_ID)}`,
    );

    const archived = details.getByRole("link", {
      name: /Compare sidebar badges/,
    });
    await expect(archived).toHaveCount(0);
    await details
      .getByRole("region", { exact: true, name: "Agents" })
      .getByRole("button", { name: /^All \d+$/ })
      .click();
    await expect(
      details
        .getByRole("region", { exact: true, name: "Finished" })
        .getByRole("link", { name: /Compare sidebar badges/ }),
    ).toBeVisible();
    await expect(archived.getByRole("img", { name: anyStatus })).toHaveCount(0);
    await details.getByRole("button", { name: "Back to details" }).click();
    await expect(archived).toHaveCount(0);
  });

  test("sends a message from a Thread page", async ({ page, dashboard }) => {
    const message = "Check the row order again";
    const sends: Array<{ message: string; url: string }> = [];
    await page.route("**/api/threads/*/messages", async (route) => {
      const body = route.request().postDataJSON() as { message: string };
      sends.push({ message: body.message, url: route.request().url() });
      await route.fulfill({
        json: {
          threadId: THREAD_ID,
          messageId: "thread-message",
          status: "accepted",
        },
      });
    });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );

    await page.getByLabel("Continue this thread").fill(message);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => sends)
      .toEqual([
        {
          message,
          url: `${dashboard.baseURL}/api/threads/${encodeURIComponent(THREAD_ID)}/messages`,
        },
      ]);
    await expect(page.getByText(message)).toBeVisible();
  });

  async function holdArchives(page: Page) {
    const calls: Array<{
      applyToChildren?: boolean;
      archived: boolean;
      threadIds: string[];
    }> = [];
    const held: Request[] = [];
    let release: (() => void) | undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/threads/archive", async (route) => {
      const body = route.request().postDataJSON() as {
        applyToChildren?: boolean;
        archived: boolean;
        threads: { threadId: string }[];
      };
      calls.push({
        applyToChildren: body.applyToChildren,
        archived: body.archived,
        threadIds: body.threads.map((conversation) => conversation.threadId),
      });
      held.push(route.request());
      await released;
      await route.continue();
    });
    return {
      calls,
      release: async () => {
        release?.();
        await Promise.all(held.map((request) => request.response()));
      },
    };
  }

  test("archives a Thread from its page", async ({ page, dashboard }) => {
    const { calls: archiveCalls, release: releaseArchive } =
      await holdArchives(page);
    const threadUrl = `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`;
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = conversationsList(page);
    const threadRow = list.getByRole("link", {
      name: /Check pinned row order/,
    });
    const nestedRow = list.getByRole("link", {
      name: /Recheck pin order in Safari/,
    });
    const rootRow = list.getByRole("link", {
      name: /Dashboard QA edge cases/,
    });
    const openMenu = page.getByRole("button", {
      name: "Thread menu",
      exact: true,
    });
    const openMenus = page.getByRole("button", {
      name: "Close thread menu",
    });
    await expect(threadRow).toBeVisible();
    await expect(nestedRow).toBeVisible();
    await threadRow.click();
    await expect(page).toHaveURL(threadUrl);

    await openMenu.click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await expect(openMenus).toHaveCount(0);
    await page
      .getByRole("alertdialog", {
        name: "Also archive its child threads?",
      })
      .getByRole("button", { name: "Archive" })
      .click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await expect
      .poll(() => archiveCalls)
      .toEqual([
        { applyToChildren: true, archived: true, threadIds: [THREAD_ID] },
      ]);
    await expect(threadRow).toHaveCount(0);
    await expect(nestedRow).toHaveCount(0);
    await page.route("**/api/versions*", (route) =>
      route.fulfill({
        json: {
          threadDetails: {},
          threads: "moved",
          inboxItems: "mock",
          spend: "mock",
        },
      }),
    );
    await page.clock.setFixedTime(NOW_MS + 60_000);
    const refetch = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/threads",
    );
    await page.evaluate(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await refetch;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect(threadRow).toHaveCount(0);
    await expect(nestedRow).toHaveCount(0);
    await releaseArchive();
    await expect(rootRow).toBeVisible();

    await page.goto(threadUrl);
    await openMenu.click();
    await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
    await expect(openMenus).toHaveCount(0);
    await page.getByRole("link", { name: "Back to Threads" }).click();
    await openConversations(page);
    await expect(threadRow).toBeVisible();
    await expect(nestedRow).toBeVisible();
    await expect
      .poll(() => archiveCalls)
      .toEqual([
        { applyToChildren: true, archived: true, threadIds: [THREAD_ID] },
        {
          applyToChildren: true,
          archived: false,
          threadIds: [THREAD_ID],
        },
      ]);
    await releaseArchive();
  });

  test("archives a nested Thread without its parent", async ({
    page,
    dashboard,
  }) => {
    const archive = await holdArchives(page);
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = conversationsList(page);
    const threadRow = list.getByRole("link", {
      name: /Check pinned row order/,
    });
    const nestedRow = list.getByRole("link", {
      name: /Recheck pin order in Safari/,
    });
    await nestedRow.click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(NESTED_THREAD_ID)}`,
    );

    await page
      .getByRole("button", { name: "Thread menu", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Archive for everyone?" })
      .getByRole("button", { name: "Archive" })
      .click();
    await expect.poll(() => archive.calls.length).toBe(1);
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await expect(nestedRow).toHaveCount(0);
    await expect(threadRow).toBeVisible();
    await archive.release();

    const restore = await holdArchives(page);
    await page
      .getByRole("button", { name: /Undo archive for Recheck pin order/ })
      .click();
    await expect.poll(() => restore.calls.length).toBe(1);
    await expect(nestedRow).toBeVisible();
    const rowNames = await list.getByRole("link").allTextContents();
    const parentIndex = rowNames.findIndex((name) =>
      name.includes("Check pinned row order"),
    );
    expect(rowNames[parentIndex + 1]).toContain("Recheck pin order in Safari");
    await restore.release();
  });

  test("archives a Thread from its list row", async ({ page, dashboard }) => {
    const archive = await holdArchives(page);
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const list = conversationsList(page);
    const threadRow = list.getByRole("link", {
      name: /Check pinned row order/,
    });
    const nestedRow = list.getByRole("link", {
      name: /Recheck pin order in Safari/,
    });

    await threadRow.hover();
    await list
      .getByRole("button", { name: "Archive Check pinned row order" })
      .click();
    await page
      .getByRole("alertdialog", {
        name: "Also archive its child threads?",
      })
      .getByRole("button", { name: "Archive" })
      .click();
    await expect
      .poll(() => archive.calls)
      .toEqual([
        {
          applyToChildren: true,
          archived: true,
          threadIds: [THREAD_ID],
        },
      ]);
    await expect(threadRow).toHaveCount(0);
    await expect(nestedRow).toHaveCount(0);
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await archive.release();
  });

  test("links Threads and shows Tasks as chips in the parent transcript", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(ROOT_ID)}`,
    );
    const transcript = page.getByLabel("Thread transcript");

    await expect(
      transcript
        .getByRole("region", { name: "Thread: Check pinned row order" })
        .getByText("done", { exact: true }),
    ).toBeVisible();
    const threadStart = transcript.getByRole("button", {
      name: "Started Check pinned row order",
    });
    const openThread = transcript.getByRole("link", {
      name: "Open Thread Check pinned row order",
    });
    await expect(threadStart).toHaveAttribute("aria-expanded", "false");
    await expect(threadStart.getByRole("img", { name: anyStatus })).toHaveCount(
      0,
    );
    await expect(openThread).toBeHidden();
    await threadStart.click();
    await expect(
      transcript.getByText(
        "Check pinned row order with the person who reported it.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(openThread).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    await threadStart.click();
    await expect(openThread).toBeHidden();
    const archivedStart = transcript.getByRole("button", {
      name: "Started Compare sidebar badges",
    });
    await expect(archivedStart).toHaveAttribute("aria-expanded", "true");
    await expect(archivedStart.getByRole("img")).toHaveCount(0);
    await expect(
      transcript.getByRole("link", {
        name: "Open Thread Compare sidebar badges",
      }),
    ).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent(ARCHIVED_THREAD_ID)}`,
    );

    await screenshot(page, "conversation-task-line");
    const chip = transcript.getByRole("button", {
      name: /^Open Review the dashboard plan transcript/,
    });
    const drawer = page.getByRole("dialog", {
      name: "Review the dashboard plan",
    });
    const details = page.getByRole("complementary", {
      name: "Thread details",
      exact: true,
    });
    await expect(details).toBeVisible();
    await holdEscapeOverDrawer(chip, drawer);
    await chip.click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(details).toBeVisible();

    const sent = transcript.getByRole("group", {
      name: "Message to Review the dashboard plan",
    });
    const received = transcript.getByRole("group", {
      name: "Message from Review the dashboard plan",
    });
    await expect(sent.getByRole("img", { name: "Delivered" })).toBeVisible();
    await expect(sent).toContainText("after a hard reload");
    await expect(
      sent.getByRole("link", { name: "Review the dashboard plan" }),
    ).toHaveAttribute("href", `/conversations/${encodeURIComponent(TASK_ID)}`);
    await expect(received).toContainText("keeps the order");
    await expect(received).not.toContainText("agent-message");
    await expect(
      transcript
        .getByRole("group", { name: "Message to reviewer" })
        .getByRole("img", { name: "Delivered" }),
    ).toBeVisible();
    const refused = transcript.getByRole("group", {
      name: "Message to designer",
    });
    await expect(refused.getByRole("img", { name: "Refused" })).toBeVisible();
    await expect(
      refused.getByText(
        'Not "parent", a child agent of this conversation, or a top-level agent that you can message.',
        { exact: true },
      ),
    ).toBeVisible();
    const peerTitle = "Guardian false positive on a direct ask";
    const fromPeer = transcript.getByRole("group", {
      name: `Message from Morgan Lee via ${peerTitle}`,
    });
    await expect(
      fromPeer.getByRole("link", { name: peerTitle }),
    ).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent("slack:CQA789:1770028800.000300")}`,
    );
    await expect(
      transcript
        .getByRole("group", { name: `Message to ${peerTitle}` })
        .getByRole("img", { name: "Queued" }),
    ).toBeVisible();
    await expect(
      page.getByText("You left. A participant can invite you back."),
    ).toBeVisible();
    await sent.scrollIntoViewIfNeeded();
    await screenshot(page, "conversation-agent-messages", { lightTheme: true });
    await fromPeer.scrollIntoViewIfNeeded();
    await screenshot(page, "conversation-top-level-agent-messages");

    await archivedStart.scrollIntoViewIfNeeded();
    await screenshot(page, "conversation-thread-cards", { view: "desktop" });
    await page.setViewportSize({ height: 844, width: 390 });
    await archivedStart.scrollIntoViewIfNeeded();
    await screenshot(page, "conversation-thread-cards", { view: "mobile" });
    await page.setViewportSize({ height: 900, width: 1440 });
    const outlineRead = waitForOutlineRead(page, THREAD_ID);
    await threadStart.click();
    await openThread.click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    await outlineRead;
  });

  test("a held Esc with Details closed stays on the page", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(ROOT_ID)}`,
    );
    const transcript = page.getByLabel("Thread transcript");
    const details = page.getByRole("complementary", {
      name: "Thread details",
      exact: true,
    });
    await expect(details).toBeVisible();
    await page.getByRole("button", { name: "Close thread details" }).click();
    await expect(details).toBeHidden();
    const chip = transcript.getByRole("button", {
      name: /^Open Review the dashboard plan transcript/,
    });
    const drawer = page.getByRole("dialog", {
      name: "Review the dashboard plan",
    });
    await holdEscapeOverDrawer(chip, drawer);
    await chip.click();
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(ROOT_ID)}`,
    );
  });

  test("shows the breadcrumb, status, and Turn authors of a Thread", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );

    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(
      breadcrumb.getByRole("heading", { name: "Check pinned row order" }),
    ).toBeVisible();
    await expect(
      breadcrumb.getByRole("link", { name: "Dashboard QA edge cases" }),
    ).toHaveAttribute("href", `/conversations/${encodeURIComponent(ROOT_ID)}`);
    const header = page.locator("header").filter({ has: breadcrumb });
    await expect(header.getByRole("img", { name: anyStatus })).toHaveCount(0);

    const transcript = page.getByLabel("Thread transcript");
    const parentInput = transcript.getByRole("group", {
      name: "Message from Dashboard QA edge cases",
    });
    await expect(parentInput).toBeVisible();
    await expect(transcript.getByText("Taylor Chen")).toBeVisible();
    await expect(
      transcript.getByText(/getsentry\/junior#2950 checks failed/),
    ).toBeHidden();
    await expect(parentInput).toHaveCount(1);
    await screenshot(page, "conversation-thread-page");

    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(NESTED_THREAD_ID)}`,
    );
    await expect(
      breadcrumb.getByRole("heading", { name: "Recheck pin order in Safari" }),
    ).toBeVisible();
    await breadcrumb
      .getByRole("link", { name: "Check pinned row order" })
      .click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
  });

  test("lists the working child agents above the composer", async ({
    page,
    dashboard,
  }) => {
    await page.clock.setFixedTime(NOW_MS);
    await routeWorkingAgents(page);
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    const pill = page.getByRole("button", { name: "3 agents working" });
    await expect(pill).toBeVisible();
    await pill.click();
    const menu = page.getByRole("menu", { name: "Working agents" });
    const items = menu.getByRole("menuitem");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveText(`reviewer${LONG_TASK_TITLE}43s`);
    await expect(items.nth(1)).toHaveText("Recheck pin order in Safari15m 16s");
    await expect(items.nth(2)).toHaveText("Review the dashboard plan");
    await screenshot(page, "conversation-working-agents");

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(pill).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: LONG_TASK_TITLE });
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    await pill.click();
    await items.nth(1).click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(NESTED_THREAD_ID)}`,
    );
  });

  test("keeps the working agents and Send on a phone, and Settings hide them", async ({
    page,
    dashboard,
  }) => {
    await routeWorkingAgents(page);
    await page.setViewportSize({ height: 640, width: 320 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    const pill = page.getByRole("button", { name: "3 agents working" });
    await expect(pill).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toBeInViewport();
    await screenshot(page, "conversation-working-agents-phone");

    await page.goto(`${dashboard.baseURL}/settings`);
    const setting = page.getByRole("checkbox", { name: "Working agents" });
    await expect(setting).toBeChecked();
    await setting.click();
    await expect(setting).not.toBeChecked();
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`,
    );
    await expect(page.getByLabel("Continue this thread")).toBeVisible();
    await expect(pill).toHaveCount(0);
  });

  test("shows the breadcrumb and status of a Task, and no composer", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(TASK_ID)}`,
    );
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(
      breadcrumb.getByRole("heading", { name: "Review the dashboard plan" }),
    ).toBeVisible();
    const header = page.locator("header").filter({ has: breadcrumb });
    await expect(header.getByRole("img", { name: anyStatus })).toHaveCount(0);
    await expect(page.getByLabel("Continue this thread")).toHaveCount(0);
    await screenshot(page, "conversation-task-page");
  });
});

async function holdEscapeOverDrawer(chip: Locator, drawer: Locator) {
  await chip.click();
  await expect(drawer).toBeVisible();
  const keyboard = chip.page().keyboard;
  await keyboard.down("Escape");
  await expect(drawer).toBeHidden();
  await keyboard.down("Escape");
  await keyboard.down("Escape");
  await keyboard.up("Escape");
}
