import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../test";
import { mobile, screenshot } from "../screenshot";
import { viewAsParticipant } from "./conversationMenu";

test.describe("new UI", () => {
  function threadsList(page: Page): Locator {
    return page.getByRole("region", { name: "Threads", exact: true });
  }

  function rowLink(scope: Page | Locator, title: string): Locator {
    const page = "page" in scope ? scope.page() : scope;
    return scope
      .getByRole("link", { exact: true, name: title })
      .and(page.locator("a[data-inbox-head]"));
  }

  async function sectionOf(
    list: Locator,
    title: string,
  ): Promise<string | null> {
    return list
      .locator("section[aria-label]")
      .filter({
        has: rowLink(list.page(), title),
      })
      .first()
      .getAttribute("aria-label");
  }

  test.describe("conversation rows", () => {
    test("a pin keeps its place, and Pinned lists only the pins", async ({
      page,
      dashboard,
    }) => {
      await viewAsParticipant(page);
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const list = threadsList(page);
      const title = "Investigate checkout latency";
      const row = rowLink(list, title);
      await expect(row).toBeVisible();
      const section = await sectionOf(list, title);
      await expect(list.getByRole("region", { name: "Pinned" })).toHaveCount(0);

      const pinRequest = page.waitForRequest(
        (request) =>
          request.method() === "PATCH" && request.url().endsWith("/pin"),
      );
      await row.hover();
      await list.getByRole("button", { name: `Pin ${title}` }).click();
      expect((await pinRequest).postDataJSON()).toEqual({ pinned: true });

      await row.hover();
      await expect(
        list.getByRole("button", { name: `Unpin ${title}` }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => sectionOf(list, title)).toBe(section);
      await expect(list.getByRole("region", { name: "Pinned" })).toHaveCount(0);
      await expect(
        page
          .getByRole("list", { name: "In flight" })
          .getByRole("link", { name: new RegExp(title) }),
      ).toBeVisible();

      const rowsToShow = page.getByRole("navigation", {
        name: "Threads to show",
      });
      const all = rowsToShow.getByRole("link", { exact: true, name: "All" });
      const pinnedTab = rowsToShow.getByRole("link", {
        exact: true,
        name: "Pinned",
      });
      await expect(all).toHaveAttribute("aria-current", "page");
      await pinnedTab.click();
      await expect(page).toHaveURL(/[?&]pinned=1/);
      await expect(pinnedTab).toHaveAttribute("aria-current", "page");
      const rows = list.getByRole("listitem");
      await expect(rows).toHaveCount(1);
      await expect(row).toBeVisible();
      await page.reload();
      await expect(pinnedTab).toHaveAttribute("aria-current", "page");
      await expect(rows).toHaveCount(1);
      await screenshot(page, "conversations-pinned", {
        lightTheme: true,
        view: "desktop",
      });

      await row.hover();
      const unpin = list.getByRole("button", { name: `Unpin ${title}` });
      await expect(unpin).toHaveAttribute("aria-pressed", "true");
      await unpin.click();
      await expect(row).toHaveCount(0);
      await expect(page.getByText(/^Nothing pinned\./)).toBeVisible();

      await all.click();
      await expect(page).not.toHaveURL(/[?&]pinned=1/);
      await expect(row).toBeVisible();
      await expect.poll(() => sectionOf(list, title)).toBe(section);
    });

    test("the state filters list only the Conversations in that state, also after a reload", async ({
      page,
      dashboard,
    }) => {
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const list = threadsList(page);
      const rows = list.getByRole("listitem");
      const waiting = rows.filter({
        has: page.getByRole("img", {
          name: /^(Waiting on you|Needs input|Failed)$/,
        }),
      });
      const working = rowLink(list, "Investigate checkout latency");
      const asking = rowLink(list, "Roll out payments-v42");
      await expect(working).toBeVisible();
      await expect(asking).toBeVisible();
      const filters = page.getByRole("navigation", {
        name: "Threads to show",
      });
      const filter = (name: string) =>
        filters.getByRole("link", { exact: true, name });
      await expect(filter("All")).toHaveAttribute("aria-current", "page");
      await expect(filters.getByRole("link")).toHaveText([
        /^Done$/,
        /^Watching$/,
        /^Working$/,
        /^Needs you$/,
        /^Pinned$/,
        /^All$/,
      ]);
      await screenshot(page, "conversation-state-filters", {
        lightTheme: true,
      });

      await filter("Needs you").click();
      await expect(page).toHaveURL(/[?&]state=needs_you/);
      await expect(asking).toBeVisible();
      await expect(working).toHaveCount(0);
      await expect.poll(() => rows.count()).toBeGreaterThan(0);
      expect(await waiting.count()).toBe(await rows.count());
      await page.reload();
      await expect(filter("Needs you")).toHaveAttribute("aria-current", "page");
      await expect(asking).toBeVisible();
      await expect(working).toHaveCount(0);

      await filter("Working").click();
      await expect(working).toBeVisible();
      await expect(asking).toHaveCount(0);

      await filter("Done").click();
      await expect(rowLink(list, "Direct Message")).toBeVisible();
      await expect(working).toHaveCount(0);
      await expect(asking).toHaveCount(0);
      await expect(waiting).toHaveCount(0);

      await filter("Watching").click();
      await expect(
        page.getByText("No threads match these filters"),
      ).toBeVisible();

      await filter("All").click();
      await expect(page).not.toHaveURL(/[?&]state=/);
      await expect(working).toBeVisible();
      await expect(asking).toBeVisible();
    });

    test("lists the rows of the conversation menu in the row menu", async ({
      page,
      dashboard,
    }) => {
      await viewAsParticipant(page);
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const list = threadsList(page);
      const finishedRow = list.getByRole("link", {
        name: /Closed issue summary/,
      });
      await finishedRow.click({ button: "right" });
      const menu = page.getByRole("menu");
      const rows = menu.getByRole("menuitem");
      await expect(menu).toBeVisible();
      const opened = await rows.allTextContents();
      await expect(
        menu.getByRole("menuitem", { name: "Copy as Markdown" }),
      ).not.toHaveAttribute("aria-disabled", "true");
      expect(await rows.allTextContents()).toEqual(opened);
      await expect(menu).toMatchAriaSnapshot(`
        - menuitem "Share"
        - menuitem "Pin"
        - menuitem "Rename"
        - menuitem "Copy as Markdown"
        - separator
        - menuitem "Join"
        - separator
        - menuitem "Open event log"
        - menuitem "Open in Sentry"
        - separator
        - menuitem "Archive"
      `);
      await expect(menu.getByRole("menuitem", { name: "Pin" })).toHaveAttribute(
        "aria-keyshortcuts",
        "P",
      );
      await screenshot(page, "conversation-row-context-menu", {
        lightTheme: true,
        view: "desktop",
      });
    });

    test("on a phone, the row menu is an action sheet, and Rename is a sheet", async ({
      page,
      dashboard,
    }) => {
      await viewAsParticipant(page);
      await page.setViewportSize(mobile);
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const row = threadsList(page).getByRole("link", {
        name: /Closed issue summary/,
      });
      await row.click({ button: "right" });
      const cancel = page.getByRole("menuitem", { name: "Cancel" });
      await expect(cancel).toBeVisible();
      await screenshot(page, "conversation-row-action-sheet", {
        view: "mobile",
      });
      await cancel.click();
      await expect(page.getByRole("menu")).toHaveCount(0);

      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const rename = page.getByRole("dialog", { name: "Rename thread" });
      await expect(page.getByRole("textbox", { name: "Title" })).toBeFocused();
      await screenshot(page, "conversation-rename-sheet", { view: "mobile" });
      await rename.getByRole("button", { exact: true, name: "Close" }).click();
      await expect(rename).toHaveCount(0);
    });

    test("renames a conversation from the row menu", async ({
      page,
      dashboard,
    }) => {
      await viewAsParticipant(page);
      await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
      const list = threadsList(page);
      const renameRequest = page.waitForRequest(
        (request) =>
          request.method() === "PATCH" &&
          /^\/api\/threads\/[^/]+$/.test(new URL(request.url()).pathname),
      );
      await list
        .getByRole("link", { name: /Closed issue summary/ })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const titleInput = page.getByRole("textbox", { name: "Title" });
      await expect(titleInput).toBeFocused();
      await expect(titleInput).toHaveValue("Closed issue summary");
      await titleInput.fill("  Closed issue follow-up ");
      await page.getByRole("button", { name: "Save" }).click();
      expect((await renameRequest).postDataJSON()).toEqual({
        title: "Closed issue follow-up",
      });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const renamedRow = list.getByRole("link", {
        name: /Closed issue follow-up/,
      });
      await expect(renamedRow).toBeVisible();

      await page.reload();
      await expect(renamedRow).toBeVisible();
    });
  });
});
