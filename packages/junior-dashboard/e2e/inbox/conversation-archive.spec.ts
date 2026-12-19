import { threadMenuRow, viewAsParticipant } from "./conversationMenu";
import type { Locator, Route } from "@playwright/test";
import { mockInboxItems, openRow } from "./inbox-fixture";
import { expect, test } from "../test";
import { pickOption } from "../pick-option";
import { NOW_MS } from "../../src/mock-reporting/fixtures";
import { mockFeedPage } from "../mock-reports";

const ARCHIVE_PATH = "/api/threads/archive";

function archiveReply(route: Route, archivedAt: string | null) {
  const { threads } = route.request().postDataJSON() as {
    threads: { threadId: string }[];
  };
  return {
    json: {
      threads: threads.map(({ threadId }) => ({
        archivedAt,
        threadId,
      })),
    },
  };
}

async function restOnRow(head: Locator) {
  await head.hover();
  const row = head.locator("xpath=ancestor::*[@data-inbox-row][1]");
  let last = "";
  await expect
    .poll(
      async () => {
        const now = await row.evaluate(
          (element) =>
            `${(element as HTMLElement).style.transform}:${
              element
                .getAnimations({ subtree: true })
                .filter(
                  (run) =>
                    run.playState === "running" &&
                    !(run instanceof CSSAnimation),
                ).length
            }`,
        );
        const settled = now === last;
        last = now;
        return settled;
      },
      { intervals: [250] },
    )
    .toBe(true);
}

test.describe("new UI", () => {
  test.beforeEach(async ({ page }) => viewAsParticipant(page));

  test("finds an old archived conversation by title and restores it", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const sidebarLink = page.getByRole("link", {
      name: /Archived restore target/,
    });
    await expect(sidebarLink).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Go to thread" });
    await palette.getByRole("combobox").fill("archived restore");
    await pickOption(
      palette.getByRole("option", {
        name: /Archived restore target.*Archived/,
      }),
    );
    await expect(
      page.getByRole("heading", { name: "Archived restore target" }),
    ).toBeVisible();

    const restoreRequest = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith(ARCHIVE_PATH),
    );
    await page.getByRole("button", { name: "Thread menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Restore", exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", "A");
    await page.keyboard.press("a");
    expect((await restoreRequest).postDataJSON()).toMatchObject({
      archived: false,
    });
    await page.getByRole("button", { name: "Thread menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Archive", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await expect(sidebarLink).toBeVisible();
  });

  test("archives and restores a conversation from its row", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await mockInboxItems(page, { open: [] });
    let archived = false;
    await page.route(/\/api\/threads(?:\?.*)?$/, async (route) => {
      const feed = await mockFeedPage(route);
      await route.fulfill({
        json: {
          ...feed,
          threads: feed.threads
            .filter(
              (conversation: { displayTitle: string }) =>
                !archived ||
                conversation.displayTitle !== "Dashboard QA edge cases",
            )
            .map((conversation: Record<string, unknown>) => ({
              ...conversation,
              isParticipant: true,
            })),
        },
      });
    });
    await page.route("**/api/threads/archive", async (route) => {
      const request = route.request().postDataJSON();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      archived = request.archived;
      await route.fulfill(
        archiveReply(route, archived ? "2026-08-21T16:45:00.000Z" : null),
      );
    });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const threadLink = page.getByRole("link", {
      name: /Dashboard QA edge cases/,
    });
    const archiveButton = page.getByRole("button", {
      name: "Archive Dashboard QA edge cases",
    });
    await threadLink.hover();

    const currentUrl = page.url();
    const archiveRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith(ARCHIVE_PATH),
    );
    await archiveButton.click();
    await expect(threadLink).toHaveCount(0);
    const archiveRequest = await archiveRequestPromise;
    expect(archiveRequest.postDataJSON()).toMatchObject({ archived: true });
    expect(page.url()).toBe(currentUrl);

    const undoNotice = page.getByRole("dialog").filter({
      hasText: "Thread archived",
    });
    await expect(undoNotice).toBeVisible();
    await expect(undoNotice).toContainText("Dashboard QA edge cases");

    const restoreRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith(ARCHIVE_PATH),
    );
    await page
      .getByRole("button", {
        name: "Undo archive for Dashboard QA edge cases",
      })
      .click();
    await expect(threadLink).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Undo archive for Dashboard QA edge cases",
      }),
    ).toHaveText("Restoring…");
    const restoreRequest = await restoreRequestPromise;
    expect(restoreRequest.postDataJSON()).toMatchObject({ archived: false });
    await expect(undoNotice).toHaveCount(0);
    await expect(threadLink).toBeVisible();
    expect(page.url()).toBe(currentUrl);
  });

  test("returns to its list at once and reports a failed archive while hidden", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    let releaseArchive!: () => void;
    const archiveReleased = new Promise<void>((resolve) => {
      releaseArchive = resolve;
    });
    await page.route("**/api/threads/archive", async (route) => {
      await archiveReleased;
      await route.fulfill({ json: { error: "Archive failed" }, status: 500 });
    });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await openRow(page.getByRole("link", { name: /Dashboard QA edge cases/ }));
    await expect(
      page.getByRole("heading", { name: "Dashboard QA edge cases" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Hide sidebar" }).click();
    await page.getByRole("button", { name: "Thread menu" }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();

    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    const threadLink = page.getByRole("link", {
      name: /Dashboard QA edge cases/,
    });
    await expect(threadLink).toHaveCount(0);
    releaseArchive();

    const archiveError = page.getByRole("alert").filter({
      hasText: "Could not archive",
    });
    await expect(archiveError).toContainText("Dashboard QA edge cases");
    await page.getByRole("button", { name: "Show sidebar" }).click();
    await expect(threadLink).toBeVisible();
  });

  test("on a phone, an archive toast keeps its Undo in reach", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 844, width: 390 });
    await page.route("**/api/threads/archive", (route) =>
      route.fulfill(
        archiveReply(
          route,
          route.request().postDataJSON().archived
            ? "2026-08-21T16:45:00.000Z"
            : null,
        ),
      ),
    );
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await openRow(page.getByRole("link", { name: /Dashboard QA edge cases/ }));
    await page.getByRole("button", { name: "Thread menu" }).click();
    await threadMenuRow(page, "Archive").click();

    const undoNotice = page
      .getByRole("region", { name: "Notifications" })
      .getByRole("dialog", { name: "Thread archived" });
    const restoreRequest = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(ARCHIVE_PATH) &&
        request.postDataJSON().archived === false,
    );
    await undoNotice
      .getByRole("button", { name: "Undo archive for Dashboard QA edge cases" })
      .click();
    await restoreRequest;
    await expect(undoNotice).toHaveCount(0);
  });

  test("confirms a child archive and archives its children too", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.route("**/api/threads/archive", (route) =>
      route.fulfill(archiveReply(route, "2026-08-21T16:45:00.000Z")),
    );
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("junior:internal:dashboard-qa:advisor-plan")}`,
    );
    await page.getByRole("button", { name: "Thread menu" }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();

    const confirm = page.getByRole("alertdialog", {
      name: "Also archive its child threads?",
    });
    await expect(confirm).toContainText("for everyone");
    const archived = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(ARCHIVE_PATH),
    );
    await confirm.getByRole("button", { name: "Archive" }).click();
    expect((await archived).request().postDataJSON()).toMatchObject({
      applyToChildren: true,
      archived: true,
    });
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
  });

  test("shows why a child restore is refused", async ({ page, dashboard }) => {
    const error =
      "Conversation junior:internal:dashboard-qa:advisor-plan above this one is archived. Restore it first.";
    await page.route("**/api/threads/archive", (route) =>
      route.fulfill({ json: { error }, status: 409 }),
    );
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("junior:internal:dashboard-qa:archived-thread")}`,
    );
    await page.getByRole("button", { name: "Thread menu" }).click();
    await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
    await expect(page.getByText(error)).toBeVisible();
  });

  test.describe("expires the archive undo notice", () => {
    test.use({ controlTimers: true });
    test("expires the archive undo notice", async ({ page, dashboard }) => {
      await page.route("**/api/threads/archive", async (route) => {
        await route.fulfill(archiveReply(route, "2026-08-21T16:45:00.000Z"));
      });
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

      const threadLink = page.getByRole("link", {
        name: /Dashboard QA edge cases/,
      });
      await threadLink.hover();
      await page.clock.pauseAt(NOW_MS + test.info().timeout);
      await page
        .getByRole("button", { name: "Archive Dashboard QA edge cases" })
        .click();

      const undo = page.getByRole("button", {
        name: "Undo archive for Dashboard QA edge cases",
      });
      await expect(undo).toBeVisible();
      await page.clock.fastForward(5_000);
      await expect(undo).toBeVisible();
      await page.clock.fastForward(1_000);
      await page.clock.resume();
      await expect(undo).toHaveCount(0);
    });
  });

  test.describe("keeps undo through a slow failed restore", () => {
    test.use({ controlTimers: true });
    test("keeps undo through a slow failed restore", async ({
      page,
      dashboard,
    }) => {
      let releaseRestore!: () => void;
      const restoreReleased = new Promise<void>((resolve) => {
        releaseRestore = resolve;
      });
      let restoreRequests = 0;
      await page.route("**/api/threads/archive", async (route) => {
        const archived = route.request().postDataJSON().archived;
        if (archived) {
          await route.fulfill(archiveReply(route, "2026-08-21T16:45:00.000Z"));
          return;
        }
        restoreRequests += 1;
        if (restoreRequests === 1) {
          await restoreReleased;
          await route.fulfill({
            json: { error: "Restore failed" },
            status: 500,
          });
          return;
        }
        await route.fulfill(archiveReply(route, null));
      });
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

      await page.getByRole("link", { name: /Dashboard QA edge cases/ }).hover();
      await page.clock.pauseAt(NOW_MS + test.info().timeout);
      await page
        .getByRole("button", { name: "Archive Dashboard QA edge cases" })
        .click();
      const undo = page.getByRole("button", {
        name: "Undo archive for Dashboard QA edge cases",
      });
      await page.clock.fastForward(5_000);
      await undo.click();
      await expect(undo).toHaveText("Restoring…");
      await expect(undo).toBeDisabled();

      await page.clock.fastForward(3_000);
      await expect(undo).toHaveText("Restoring…");

      releaseRestore();
      const restoreError = page.getByRole("dialog").filter({
        hasText: "Could not restore",
      });
      await expect(restoreError).toContainText("Dashboard QA edge cases");
      await expect(undo).toHaveText("Undo");
      await page.clock.resume();
      await undo.click();
      await expect(undo).toHaveCount(0);
      expect(restoreRequests).toBe(2);
    });
  });

  test.describe("resets the archive undo timer when archiving another conversation", () => {
    test.use({ controlTimers: true });
    test("resets the archive undo timer when archiving another conversation", async ({
      page,
      dashboard,
    }) => {
      await page.route("**/api/threads/archive", async (route) => {
        await route.fulfill(archiveReply(route, "2026-08-21T16:45:00.000Z"));
      });
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

      await restOnRow(
        page.getByRole("link", { name: /Dashboard QA edge cases/ }),
      );
      await page
        .getByRole("button", { name: "Archive Dashboard QA edge cases" })
        .click();
      const firstUndo = page.getByRole("button", {
        name: "Undo archive for Dashboard QA edge cases",
      });
      await expect(firstUndo).toBeVisible();

      await page.clock.fastForward(5_000);
      await restOnRow(
        page.getByRole("link", { name: /Checkout latency triage/ }),
      );
      await page
        .getByRole("button", { name: "Archive Checkout latency triage" })
        .click();

      const secondUndo = page.getByRole("button", {
        name: "Undo archive for Checkout latency triage",
      });
      await expect(secondUndo).toBeVisible();
      await expect(firstUndo).toHaveCount(0);

      await page.clock.fastForward(2_000);
      await expect(secondUndo).toBeVisible();
      await page.clock.fastForward(4_000);
      await expect(secondUndo).toHaveCount(0);
    });
  });

  test("shows archive failures after the row returns and keeps another undo", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    let archiveRequests = 0;
    await page.route("**/api/threads/archive", async (route) => {
      archiveRequests += 1;
      if (archiveRequests !== 2) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.fulfill({
          json: { error: "Archive failed" },
          status: 500,
        });
        return;
      }
      await route.fulfill(archiveReply(route, "2026-08-21T16:45:00.000Z"));
    });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

    const threadLink = page.getByRole("link", {
      name: /Dashboard QA edge cases/,
    });
    await threadLink.hover();
    await page
      .getByRole("button", { name: "Archive Dashboard QA edge cases" })
      .click();

    await expect(threadLink).toBeVisible();
    const archiveError = page.getByRole("alert").filter({
      hasText: "Could not archive",
    });
    await expect(archiveError).toBeVisible();
    await expect(archiveError).toContainText("Dashboard QA edge cases");

    await page.mouse.move(0, 0);
    await threadLink.hover();
    await page
      .getByRole("button", { name: "Archive Dashboard QA edge cases" })
      .click();
    const undo = page.getByRole("button", {
      name: "Undo archive for Dashboard QA edge cases",
    });
    await expect(undo).toBeVisible();
    await expect(archiveError).toHaveCount(0);

    await page.getByRole("link", { name: /Checkout latency triage/ }).hover();
    await page
      .getByRole("button", { name: "Archive Checkout latency triage" })
      .click();
    await expect(archiveError).toContainText("Checkout latency triage");
    await expect(undo).toBeVisible();
  });
});
