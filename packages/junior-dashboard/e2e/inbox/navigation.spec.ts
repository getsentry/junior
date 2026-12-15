import { mockAutomationCollection } from "../../src/mock-reporting/automation-collection";
import { automationReport } from "./automation-fixture";
import { startDashboardE2eServer } from "../harness";
import {
  automationAlert,
  license,
  mockInboxItems,
  openRow,
} from "./inbox-fixture";
import { expect, test } from "../test";
import { mobile, screenshot } from "../screenshot";

test.describe("new UI", () => {
  const SPEND_LABEL = "Personal model spend: 7 days $0.46, 30 days $0.46";

  test("shows the primary destinations at the top of every desktop pane", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const automationsChunk = /\/chunks\/AutomationsPage-[a-z0-9]+\.js$/;
    const automationsChunkLoads: string[] = [];
    page.on("request", (request) => {
      if (automationsChunk.test(request.url())) {
        automationsChunkLoads.push(request.url());
      }
    });
    await page.goto(`${dashboard.baseURL}/inbox`);

    const primary = page.getByRole("navigation", { name: "Primary" });
    await expect(page.getByRole("tablist")).toHaveCount(0);
    const rows = primary.getByRole("link");
    const names = [
      /^Inbox, \d+ waiting$/,
      "Snoozed",
      "Done",
      "Threads",
      "Code",
      /^Automations/,
    ];
    for (const [index, name] of names.entries())
      await expect(rows.nth(index)).toHaveAccessibleName(name);
    await expect(rows.nth(0)).toHaveAttribute("aria-current", "page");
    await expect(
      primary.getByRole("heading", { name: "Asks by type" }),
    ).toHaveCount(0);
    await expect(
      primary.getByRole("link", { name: /^(Pull requests|Decisions)/ }),
    ).toHaveCount(0);

    expect(automationsChunkLoads).toEqual([]);
    await primary.getByRole("link", { name: /^Automations/ }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations`);
    await expect(
      page.getByRole("heading", { name: "Automations", exact: true }),
    ).toBeVisible();
    expect(automationsChunkLoads).toHaveLength(1);
    await expect(
      primary.getByRole("link", { name: /^Automations/ }),
    ).toHaveAttribute("aria-current", "page");
    await expect(rows.nth(0)).toHaveAccessibleName(/^Inbox, \d+ waiting$/);
    const profile = page.getByRole("button", {
      name: /^Open profile menu for Dashboard User\./,
    });
    await expect(profile).toHaveAccessibleName(
      `Open profile menu for Dashboard User. ${SPEND_LABEL}.`,
    );
    await expect(profile).toContainText("$0.46 7d/$0.46 30d");
    await screenshot(page, "navigation-pane-automations", { view: "desktop" });

    const resize = page.getByRole("separator", { name: "Resize sidebar" });
    const paneWidth = async () =>
      Number(await resize.getAttribute("aria-valuenow"));
    const startWidth = await paneWidth();
    expect(startWidth).toBe(288);
    await resize.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(paneWidth).toBe(startWidth + 32);
    await primary.getByRole("link", { name: /^Inbox/ }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await expect.poll(paneWidth).toBe(startWidth + 32);
    await page.reload();
    await expect.poll(paneWidth).toBe(startWidth + 32);
  });

  test("the pane's search bar fits its label, and drops the shortcut chip when narrow", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const search = page.getByRole("button", { name: /^Search/ });
    const label = search.getByText("Search", { exact: true });
    const chip = search.locator("kbd");
    const shortcut = /^Search \((Ctrl K|⌘K)\)$/;
    await expect(chip).toBeVisible();
    await expect
      .poll(() => label.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect(search).toHaveAttribute("title", shortcut);
    await expect(search).toHaveAttribute(
      "aria-keyshortcuts",
      "Meta+K Control+K",
    );

    await page.evaluate(() =>
      localStorage.setItem("junior:pane-width-rem", "13"),
    );
    await page.reload();
    const resize = page.getByRole("separator", { name: "Resize sidebar" });
    await expect(resize).toHaveAttribute("aria-valuenow", "208");
    await expect(search).toBeVisible();
    await expect(chip).toBeHidden();
    await expect(search).toHaveAttribute("title", shortcut);
    await expect(search).toHaveAttribute(
      "aria-keyshortcuts",
      "Meta+K Control+K",
    );
  });

  test("an area pane's header keeps the way back and the count at the pane's minimum width", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/automations`);
    const resize = page.getByRole("separator", { name: "Resize sidebar" });
    await resize.focus();
    for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowLeft");
    await expect(resize).toHaveAttribute("aria-valuenow", "208");
    await page
      .getByRole("button", { name: /^Open profile menu for Dashboard User\./ })
      .click();
    await page.getByRole("menuitem", { name: "Memories" }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/memories`);

    // The longest way back shortens; the area's name and the count stay,
    // and the keyboard reaches both links.
    const pane = page.getByRole("navigation", {
      exact: true,
      name: "Memories",
    });
    const back = pane.getByRole("link", { exact: true, name: "Automations" });
    const count = pane.getByRole("link", { name: /^Inbox, \d+ waiting$/ });
    await expect(back).toHaveAttribute("href", "/automations");
    await expect(pane.getByRole("heading", { name: "Memories" })).toBeVisible();
    await expect(count).toBeVisible();
    await back.focus();
    await page.keyboard.press("Tab");
    await expect(count).toBeFocused();
    await screenshot(page, "memories-narrow-pane", { view: "desktop" });
  });

  test("the pane's spend meter shows both totals on one line", async ({
    page,
    dashboard,
  }) => {
    const EXACT = "Personal model spend: 7 days $2,092.01, 30 days $7,019.00";
    await page.route("**/api/people/me/spend", (route) =>
      route.fulfill({
        json: {
          generatedAt: "2026-11-16T00:00:00.000Z",
          sevenDaysUsd: 2092.01,
          source: "conversation_index",
          thirtyDaysUsd: 7019,
          windowEnd: "2026-11-16T00:00:00.000Z",
          windowStart: "2026-10-17T00:00:00.000Z",
        },
      }),
    );
    const profile = page.getByRole("button", {
      name: /^Open profile menu for Dashboard User\./,
    });
    const meter = profile.locator("[data-spend-meter]");

    await page.goto(`${dashboard.baseURL}/inbox`);
    await expect(profile).toHaveAccessibleName(
      `Open profile menu for Dashboard User. ${EXACT}.`,
    );
    await expect(meter).toHaveText("$2.1K 7d/$7K 30d");
    await expect(meter).toHaveAttribute("title", EXACT);

    await page.unroute("**/api/people/me/spend");
    await page.reload();
    await expect(meter).toHaveText("$0.46 7d/$0.46 30d");
  });

  test("Automations is a row that counts your Automations to do", async ({
    page,
    dashboard,
  }) => {
    const report = structuredClone(automationReport);
    Object.assign(
      report.automations.find((automation) => automation.id === "scheduled-1")!,
      { status: "blocked", statusReason: "GitHub access expired." },
    );
    await page.route(/\/api\/automations(?:\?.*)?$/, (route) =>
      route.fulfill({
        json: mockAutomationCollection(
          report,
          new URL(route.request().url()).searchParams,
        ),
      }),
    );
    await mockInboxItems(page, {
      open: [automationAlert("scheduled-1", "Weekly project summary")],
      automations: () =>
        mockAutomationCollection(
          report,
          new URLSearchParams({ owner: "me", scope: "attention" }),
        ).total,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const primary = page.getByRole("navigation", { name: "Primary" });
    const automations = primary.getByRole("link", { name: /^Automations/ });
    await expect(automations).toHaveAccessibleName("Automations, 1 waiting");
    await automations.click();
    const todo = page.getByRole("region", { exact: true, name: "To do" });
    await expect(todo.getByRole("listitem")).toHaveText([
      /Weekly project summary/,
    ]);
    await page.goto(`${dashboard.baseURL}/?view=automations`);
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations`);
    await page.goto(`${dashboard.baseURL}/review?bundle=automations`);
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations`);
    const runsRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/automations/runs",
    );
    await page.goto(`${dashboard.baseURL}/automations/runs`);
    await expect(automations).toHaveAttribute("aria-current", "page");
    await expect(primary.getByRole("link", { name: /^Inbox/ })).toBeVisible();
    await runsRead;
  });

  test("an old Automations link does not become the Inbox's place", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/?view=automations`);
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations`);
    const inbox = page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: /^Inbox/ });
    await expect(inbox).toHaveAttribute("href", "/inbox");
    await inbox.click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { exact: true, name: "Automations" }),
    ).toHaveCount(0);
  });

  test("the phone menu lists the same destinations, without tabs", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${dashboard.baseURL}/automations`);
    await page.getByRole("button", { name: "Open navigation" }).click();
    const sheet = page.getByRole("dialog", { name: "Navigation" });
    const primary = sheet.getByRole("navigation", { name: "Primary" });
    await expect(sheet.getByRole("tablist")).toHaveCount(0);
    await expect(
      primary.getByRole("link", { name: /^Automations/ }),
    ).toHaveAttribute("aria-current", "page");
    await primary.getByRole("link", { name: "Threads", exact: true }).click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
  });

  test("names New after the page that shows", async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [path, name] of [
      ["/", "New thread"],
      ["/inbox", "New thread"],
      ["/automations", "New automation"],
    ] as const) {
      await page.goto(`${dashboard.baseURL}${path}`);
      await expect(
        page.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    await page.getByRole("button", { name: "New automation" }).click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/conversations/new`);
    await expect(page.getByLabel("Start a thread")).toHaveText(
      /^Set up an automation that /,
      { useInnerText: true },
    );
  });

  test("N opens New conversation unless the reader types or a menu is open", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/automations`);
    const composer = page.getByLabel("Start a thread");

    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Go to thread" });
    const search = palette.getByRole("combobox");
    await expect(search).toBeFocused();
    await page.keyboard.press("n");
    await expect(search).toHaveValue("n");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    await page.keyboard.press("n");
    await expect(page).toHaveURL(`${dashboard.baseURL}/conversations/new`);
    await expect(composer).toBeFocused();
    await page.keyboard.press("n");
    await expect(composer).toHaveText("n", { useInnerText: true });

    const newButton = page.getByRole("button", { name: "New thread" });
    await expect(newButton).toHaveAttribute("aria-keyshortcuts", "N");
    await newButton.hover();
    await expect(page.getByRole("tooltip")).toHaveText(/New thread\s*N/);

    await page.route("**/api/threads", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        json: { error: "temporary failure" },
        status: 500,
      });
    });
    await page.getByRole("button", { name: "Send" }).click();
    const failed = page.getByText("Message failed to send. Try again.");
    await expect(failed).toBeVisible();
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: /^Inbox,/ })
      .click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await page.keyboard.press("n");
    await expect(composer).toBeFocused();
    await expect(failed).toBeHidden();

    await page.goto(`${dashboard.baseURL}/settings`);
    const singleKeys = page.getByRole("checkbox", {
      name: "Single-key shortcuts",
    });
    await expect(singleKeys).toBeChecked();
    await singleKeys.click();
    await expect(singleKeys).not.toBeChecked();
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: /^Inbox,/ })
      .click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
    await page.keyboard.press("n");
    await expect(newButton).not.toHaveAttribute("aria-keyshortcuts");
    await newButton.hover();
    await expect(page.getByRole("tooltip")).toHaveText("New thread");
    await expect(page).toHaveURL(`${dashboard.baseURL}/inbox`);
  });

  test("hides the pane and keeps the choice", async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/automations`);

    const primary = page.getByRole("navigation", { name: "Primary" });
    await expect(primary).toBeVisible();
    await page.getByRole("button", { name: "Hide sidebar" }).click();
    await expect(primary).toBeHidden();
    const show = page.getByRole("button", { name: "Show sidebar" });
    await expect(show).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Go to thread" }),
    ).toBeVisible();
    const spend = page.getByRole("group", { name: SPEND_LABEL, exact: true });
    await expect(spend).toBeVisible();
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(spend).toBeHidden();
    await expect(show).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(spend).toBeVisible();

    await page.reload();
    await expect(primary).toBeHidden();
    await page.goto(`${dashboard.baseURL}/inbox`);
    await expect(primary).toBeHidden();
    const entries = page.getByRole("navigation", { name: "Primary" });
    await expect(entries).toBeHidden();

    await page.keyboard.press("ControlOrMeta+b");
    await expect(primary).toBeVisible();
    await expect(entries).toBeVisible();
  });

  test("reopens each row where the reader left it", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/automations/runs`);
    const primary = page.getByRole("navigation", { name: "Primary" });
    const automations = primary.getByRole("link", { name: /^Automations/ });

    const inbox = primary.getByRole("link", { name: /^Inbox/ });
    await inbox.click();
    await expect(inbox).toHaveAttribute("aria-current", "page");
    await automations.click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations/runs`);
    await expect(automations).toHaveAttribute("aria-current", "page");
    const listRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/automations" &&
        new URL(response.url()).searchParams.get("pageSize") === "100",
    );
    await automations.click();
    await expect(page).toHaveURL(`${dashboard.baseURL}/automations`);
    await listRead;

    await page.getByRole("button", { name: /^Search/ }).click();
    await expect(
      page
        .getByRole("dialog", { name: "Go to thread" })
        .getByRole("group", { name: "Automations" })
        .getByRole("option")
        .first(),
    ).toBeVisible();
  });

  test("marks the view that opened a Conversation, and Back returns there, across reload", async ({
    page,
    dashboard,
  }) => {
    await mockInboxItems(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    const conversationUrl = `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA123:1770000000.000100")}`;
    const primary = page.getByRole("navigation", { name: "Primary" });
    const inbox = primary.getByRole("link", { name: /^Inbox/ });
    const conversations = primary.getByRole("link", {
      exact: true,
      name: "Threads",
    });
    const title = page.getByRole("heading", {
      name: "Checkout latency triage",
    });
    const backToConversations = page.getByRole("link", {
      name: "Back to Threads",
    });
    const backToInbox = page.getByRole("link", { name: "Back to Inbox" });

    await page.goto(conversationUrl);
    await expect(title).toBeVisible();
    await expect(conversations).toHaveAttribute("aria-current", "true");
    await expect(inbox).not.toHaveAttribute("aria-current");
    await expect(backToConversations).toHaveAttribute(
      "href",
      "/inbox?view=conversations",
    );
    await backToConversations.click();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await expect(conversations).toHaveAttribute("aria-current", "page");

    await openRow(
      page
        .getByRole("region", { exact: true, name: "Threads" })
        .getByRole("link", { name: /Checkout latency triage/ }),
    );
    await expect(page).toHaveURL(conversationUrl);
    await expect(conversations).toHaveAttribute("aria-current", "true");
    await page.reload();
    await expect(title).toBeVisible();
    await expect(conversations).toHaveAttribute("aria-current", "true");
    await expect(inbox).not.toHaveAttribute("aria-current");
    await expect(backToConversations).toHaveAttribute(
      "href",
      "/inbox?view=conversations",
    );
    await page.goBack();
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/inbox?view=conversations`,
    );
    await page.goForward();
    await expect(title).toBeVisible();
    await expect(conversations).toHaveAttribute("aria-current", "true");

    await page.goto(`${dashboard.baseURL}/inbox`);
    const inFlightRow = page
      .getByRole("list", { name: "In flight" })
      .getByRole("link", { name: /Investigate checkout latency/ });
    await inFlightRow.click();
    const running = page.getByRole("heading", {
      name: "Investigate checkout latency",
    });
    await expect(running).toBeVisible();
    await expect(inFlightRow).toHaveAttribute("aria-current", "page");
    await expect(inbox).toHaveAttribute("aria-current", "true");
    await page.reload();
    await expect(running).toBeVisible();
    await expect(inFlightRow).toHaveAttribute("aria-current", "page");
    await expect(inbox).toHaveAttribute("aria-current", "true");
    await expect(conversations).not.toHaveAttribute("aria-current");
    await expect(backToInbox).toHaveAttribute("href", "/inbox");
    await screenshot(page, "navigation-origin-in-flight", { lightTheme: true });
  });

  test("marks the Inbox, but not as the page, for a Conversation it opened", async ({
    page,
    dashboard,
  }) => {
    const triage = "slack:CQA123:1770000000.000100";
    await mockInboxItems(page, {
      open: [
        {
          ...license,
          threadIds: [triage],
          owner: { id: triage, kind: "conversation" },
          rootThreadId: triage,
        },
      ],
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/inbox`);
    const primary = page.getByRole("navigation", { name: "Primary" });
    const inbox = primary.getByRole("link", { name: /^Inbox/ });
    await expect(inbox).toHaveAttribute("aria-current", "page");

    await openRow(
      page
        .getByRole("region", { name: "To do" })
        .getByRole("link", { name: /Review the acme license entry/ })
        .first(),
    );
    await expect(page).toHaveURL(
      /\/conversations\/slack%3ACQA123%3A1770000000/,
    );
    await expect(
      page.getByRole("heading", { name: "Checkout latency triage" }),
    ).toBeVisible();
    await expect(inbox).toHaveAttribute("aria-current", "true");
    await screenshot(page, "navigation-origin-inbox", { lightTheme: true });
  });

  test("keeps the density choice", async ({ page, dashboard }) => {
    const root = page.locator("html");
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await expect(root).toHaveAttribute("data-density", "compact");
    const row = page
      .getByRole("region", { exact: true, name: "Threads" })
      .getByRole("listitem")
      .filter({
        has: page.getByRole("link", { name: /Checkout latency triage/ }),
      });
    const summary = row
      .getByText(/traced to payments-v42/)
      .locator("xpath=ancestor-or-self::*[contains(@class, 'line-clamp')][1]");
    await expect(summary).toHaveClass(/line-clamp-1/);

    await page.getByRole("button", { name: /Open profile menu/ }).click();
    await page
      .getByRole("menuitemradio", { name: "Comfortable density" })
      .click();
    await expect(root).toHaveAttribute("data-density", "comfortable");
    await expect(summary).toHaveClass(/line-clamp-2/);
    await page.reload({ waitUntil: "commit" });
    const cardsRead = ["pull/2201", "people/dev"].map((link) =>
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/objects" &&
          url.searchParams.getAll("url").some((value) => value.includes(link))
        );
      }),
    );
    await expect(root).toHaveAttribute("data-density", "comfortable");
    await expect(summary).toHaveClass(/line-clamp-2/);
    await Promise.all(cardsRead);
  });

  test("hides and restores the panels with the shortcuts and Zen mode", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA123:1770000000.000100")}`,
    );
    const pane = page.getByRole("navigation", { name: "Primary" });
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Thread details",
    });
    const title = page.getByRole("heading", {
      name: "Checkout latency triage",
    });
    await expect(pane).toBeVisible();
    await expect(details).toBeVisible();

    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await expect(details).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await expect(details).toBeVisible();

    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pane).toBeHidden();
    await expect(details).toBeHidden();
    await expect(title).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pane).toBeVisible();
    await expect(details).toBeVisible();

    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await expect(details).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pane).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pane).toBeVisible();
    await expect(details).toBeHidden();

    for (const path of ["/settings", "/"]) {
      await page.goto(`${dashboard.baseURL}${path}`);
      await page.keyboard.press("ControlOrMeta+Alt+KeyY");
      await expect(pane).toBeHidden();
      await expect(
        page.getByRole("button", { name: "Show sidebar" }),
      ).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+Alt+KeyY");
      await expect(pane).toBeVisible();
    }
  });

  test("Zen mode hides the page links that the pane lists", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/system`);
    const pane = page.getByRole("navigation", { name: "Primary" });
    const pageLinks = page.getByRole("navigation", {
      name: "System navigation",
    });
    await expect(pane).toBeVisible();
    await expect(pageLinks).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+KeyB");
    await expect(pane).toBeHidden();
    await expect(pageLinks).toBeVisible();

    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pageLinks).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Alt+KeyY");
    await expect(pageLinks).toBeVisible();
    await page.keyboard.press("ControlOrMeta+KeyB");
    await expect(pane).toBeVisible();
    await expect(pageLinks).toHaveCount(0);
  });

  test("mock data shows the local viewer's Inbox when auth is off", async ({
    page,
  }) => {
    const dashboard = await startDashboardE2eServer({ authRequired: false });
    try {
      await page.setViewportSize({ width: 1440, height: 1150 });
      await page.goto(`${dashboard.baseURL}/inbox`);
      const primary = page.getByRole("navigation", { name: "Primary" });
      await expect(primary.getByRole("link", { name: /^Inbox/ })).toHaveText(
        /^Inbox\s*\d+$/,
      );
      await expect(
        primary.getByRole("link", { name: "Automations" }),
      ).toBeVisible();
    } finally {
      await dashboard.close();
    }
  });

  test("sends feedback about the dashboard from the profile menu", async ({
    page,
    dashboard,
  }) => {
    const feedback: Record<string, unknown>[] = [];
    await page.addInitScript(() => {
      Object.assign(window, {
        __JUNIOR_DASHBOARD_SENTRY__: {
          dsn: "https://public@sentry.example/1",
          tracesSampleRate: 0,
        },
      });
    });
    await page.route("https://sentry.example/**", async (route) => {
      const item = route.request().postData()?.split("\n").at(-1) ?? "";
      if (item.includes('"type":"feedback"')) feedback.push(JSON.parse(item));
      await route.fulfill({ json: {} });
    });
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto(`${dashboard.baseURL}/inbox`);

    await page.getByRole("button", { name: /^Open profile menu/ }).click();
    const entry = page.getByRole("menuitem", { name: "Send feedback" });
    await expect(entry).toBeVisible();
    await screenshot(page, "inbox-feedback-entry", {
      lightTheme: true,
      view: "desktop",
    });
    await entry.click();

    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    const send = dialog.getByRole("button", { name: "Send" });
    await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(send).toBeDisabled();
    await screenshot(page, "inbox-feedback-dialog", {
      lightTheme: true,
      view: "desktop",
    });
    await dialog.getByRole("radio", { name: "The dashboard" }).click();
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Snoozed rows are hard to find");
    await send.click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Feedback sent")).toBeVisible();
    await expect.poll(() => feedback.length).toBe(1);
    expect(feedback[0]).toMatchObject({
      contexts: {
        feedback: {
          contact_email: "dev@example.com",
          message: "Snoozed rows are hard to find",
          name: "Dashboard User",
          source: "dashboard_feedback",
        },
      },
      tags: { "app.feedback.topic": "new_ui" },
    });

    await page.setViewportSize(mobile);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page
      .getByLabel("Account menu for Dashboard User")
      .getByRole("button", { name: "Send feedback" })
      .click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Navigation" }),
    ).toBeVisible();
  });
});
