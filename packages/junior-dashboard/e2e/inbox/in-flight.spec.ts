import { waitForOutlineRead } from "../harness";
import { mockInboxItems } from "./inbox-fixture";
import { desktop, screenshot } from "../screenshot";
import { expect, test } from "../test";
import { mockFeedPage } from "../mock-reports";

test.describe("new UI", () => {
  const checkout = "Investigate checkout latency";

  test("In flight lists running and pinned Conversations, and the Inbox lists neither", async ({
    dashboard,
    page,
  }) => {
    await mockInboxItems(page);
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    const inFlight = page.getByRole("list", { name: "In flight" });
    await expect(
      inFlight.getByRole("link", { name: new RegExp(checkout) }),
    ).toBeVisible();

    const list = page.getByRole("region", {
      exact: true,
      name: "Threads",
    });
    await list.getByRole("link", { name: /^Roll out payments-v42/ }).hover();
    await list
      .getByRole("button", { name: "Pin Roll out payments-v42" })
      .click();
    const pinned = inFlight.getByRole("link", {
      name: /Roll out payments-v42/,
    });
    await expect(pinned).toBeVisible();
    const unpin = inFlight.getByRole("button", {
      name: "Unpin Roll out payments-v42",
    });
    await expect(unpin).toBeVisible();
    await page.setViewportSize(desktop);
    await pinned.hover();
    await expect(
      inFlight.getByRole("button", {
        name: /^Open menu for Roll out payments-v42/,
      }),
    ).toBeVisible();
    await screenshot(page, "inbox-in-flight-hover", {
      hover: true,
      lightTheme: true,
      target: inFlight,
      view: "desktop",
    });
    const menu = page.getByRole("menu");
    await pinned.click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Unpin" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await pinned.hover();
    await inFlight
      .getByRole("button", {
        name: /^Open menu for Roll out payments-v42/,
      })
      .click();
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: /^Inbox/ })
      .click();
    const inbox = page.getByRole("region", { exact: true, name: "Inbox" });
    await expect(inbox.getByRole("region", { name: "To do" })).toBeVisible();
    await expect(
      inbox.getByRole("link", { name: /^Roll out payments-v42/ }),
    ).toHaveCount(0);
    await expect(pinned).toBeVisible();
    await screenshot(page, "inbox-in-flight", { view: "desktop" });

    const outlineRead = waitForOutlineRead(
      page,
      "slack:CQA123:1770003600.000200",
    );
    await inFlight.getByRole("link", { name: new RegExp(checkout) }).click();
    await expect(page).toHaveURL(/\/conversations\/slack%3ACQA123/);
    await outlineRead;

    const unpinned = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith("/pin"),
    );
    await unpin.click();
    expect((await unpinned).request().postDataJSON()).toEqual({
      pinned: false,
    });
    await expect(pinned).toHaveCount(0);
    await expect(page).toHaveURL(/\/conversations\/slack%3ACQA123/);
  });

  test("In flight shows every pin and busy root, pins first in the stored order, and Show more adds idle roots, with no child or Space root", async ({
    dashboard,
    page,
  }) => {
    await page.route(/\/api\/threads(\?.*)?$/, async (route) => {
      const feed = await mockFeedPage(route);
      const conversation = (
        index: number,
        displayTitle: string,
        fields: {
          space?: { id: string; name: string };
          parentThreadId?: string;
          pinnedAt: string | null;
          pinPosition?: number;
          lastMessageAt?: string;
          status: string;
          turnActive?: boolean;
        },
      ) => ({
        ...feed.threads[0],
        threadId: `slack:CFLIGHT:${1770000000 + index}.000100`,
        displayTitle,
        turnActive: fields.status === "working",
        ...fields,
      });
      return route.fulfill({
        json: {
          ...feed,
          threads: [
            ...Array.from({ length: 6 }, (_, index) =>
              conversation(index, `Running conversation ${index + 1}`, {
                pinnedAt: null,
                ...(index === 0
                  ? { status: "needs_input", turnActive: true }
                  : { status: "working" }),
              }),
            ),
            conversation(6, "Running pin", {
              pinnedAt: "2026-08-07T10:00:00.000Z",
              pinPosition: 1,
              status: "working",
            }),
            conversation(7, "Idle pin", {
              pinnedAt: "2026-08-07T10:00:00.000Z",
              pinPosition: 0,
              status: "done",
            }),
            conversation(8, "Running Space thread", {
              parentThreadId: "lead:space-billing",
              pinnedAt: null,
              status: "working",
            }),
            conversation(9, "Pinned Space thread", {
              parentThreadId: "lead:space-billing",
              pinnedAt: "2026-08-07T10:00:00.000Z",
              pinPosition: 2,
              status: "working",
            }),
            conversation(10, "Running Space root", {
              space: {
                id: "00000000-0000-4000-8000-000000000001",
                name: "Billing migration",
              },
              pinnedAt: null,
              status: "working",
            }),
            conversation(11, "Older idle conversation", {
              lastMessageAt: "2026-08-01T10:00:00.000Z",
              pinnedAt: null,
              status: "done",
            }),
            conversation(12, "Newer idle conversation", {
              lastMessageAt: "2026-08-02T10:00:00.000Z",
              pinnedAt: null,
              status: "idle",
            }),
          ],
          nextCursor: undefined,
        },
      });
    });
    await mockInboxItems(page, { open: [] });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const inFlight = page.getByRole("list", { name: "In flight" });
    const inFlightRows = [
      /Idle pin/,
      /Running pin/,
      ...Array.from(
        { length: 6 },
        (_, index) => new RegExp(`Running conversation ${index + 1}`),
      ),
    ];
    await expect(inFlight.getByRole("listitem")).toHaveText(inFlightRows);

    const showMore = page.getByRole("button", { name: "Show more" });
    await expect(showMore).toHaveAttribute("aria-expanded", "false");
    await showMore.click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await expect(inFlight.getByRole("listitem")).toHaveText([
      ...inFlightRows,
      /Newer idle conversation/,
      /Older idle conversation/,
    ]);
    const showFewer = page.getByRole("button", { name: "Show fewer" });
    await expect(showFewer).toHaveAttribute("aria-expanded", "true");
    await screenshot(page, "inbox-in-flight-expanded", { lightTheme: true });

    const save = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/api/threads/pin-order"),
    );
    await inFlight.getByRole("link", { name: /Running pin/ }).focus();
    await page.keyboard.press("Alt+ArrowUp");
    expect((await save).request().postDataJSON()).toEqual({
      threadIds: [6, 7].map(
        (index) => `slack:CFLIGHT:${1770000000 + index}.000100`,
      ),
    });

    await inFlight
      .getByRole("link", { name: /Older idle conversation/ })
      .click();
    await expect(page).toHaveURL(/\/conversations\/slack%3ACFLIGHT/);
    await expect(inFlight.getByRole("listitem")).toHaveCount(10);

    await showFewer.click();
    await expect(inFlight.getByRole("listitem")).toHaveText(inFlightRows);
    await expect(showMore).toHaveAttribute("aria-expanded", "false");
  });
});
