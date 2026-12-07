import { conversationMenuRow } from "./conversationMenu";
import { anyStatus, openRow } from "./inbox-fixture";
import { expect, test } from "../test";
import { mobile, screenshot } from "../screenshot";

test.describe("new UI", () => {
  test("opens conversation details beside the chat", async ({
    context,
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });

    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

    await expect(page.getByRole("link", { name: "Junior home" })).toBeVisible();
    await expect(page).toHaveTitle(/^\(\d+\) Conversations - Junior$/);
    const list = page.getByRole("region", {
      exact: true,
      name: "Conversations",
    });
    // The lock and the status sit in the row's meta, outside its title link.
    const rowOf = (name: RegExp) =>
      list
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name }) });
    await expect(
      rowOf(/Direct Message/).getByLabel("Private conversation"),
    ).toBeVisible();
    const publicConversation = list.getByRole("link", {
      name: /Checkout latency triage/,
    });
    const publicRow = rowOf(/Checkout latency triage/);
    await expect(publicRow.getByLabel("Private conversation")).toHaveCount(0);
    await expect(
      list
        .getByRole("listitem")
        .filter({
          has: page.getByRole("link", {
            exact: true,
            name: "Investigate checkout latency",
          }),
        })
        .getByRole("img", { name: "Working" }),
    ).toBeVisible();
    await expect(publicRow.getByRole("img", { name: "Working" })).toHaveCount(
      0,
    );
    await openRow(publicConversation);
    await expect(page).toHaveURL(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA123:1770000000.000100")}`,
    );
    await expect(
      page.getByRole("heading", { name: "Checkout latency triage" }),
    ).toBeVisible();
    await expect(page).toHaveTitle(
      /^\(\d+\) Checkout latency triage - Junior$/,
    );
    await expect(page.getByRole("note")).toHaveCount(0);

    const detailsButton = page.getByRole("button", {
      name: "Conversation details",
      exact: true,
    });
    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    const closeDetails = details.getByRole("button", {
      name: "Close conversation details",
      exact: true,
    });
    // Wide viewports open details beside the chat by default.
    await expect(details).toBeVisible();
    await expect(detailsButton).toBeHidden();
    // Live cost leads the details, not the header.
    const costMetric = details.getByRole("button", { name: /^\$0\.03$/ });
    await expect(costMetric).toBeVisible();
    // Tooltips open on keyboard focus, not on focus after a mouse click. A key
    // press first makes this a keyboard focus.
    await page.keyboard.press("Shift");
    await costMetric.focus();
    const costTooltip = page.getByRole("tooltip").filter({ hasText: /\$/ });
    await expect(costTooltip).toBeVisible();
    const tooltipId = await costTooltip.getAttribute("id");
    expect(tooltipId).toBeTruthy();
    await expect(costMetric).toHaveAttribute("aria-describedby", tooltipId!);
    await page.keyboard.press("Escape");
    await expect(costTooltip).toBeHidden();
    await expect(details).toBeVisible();

    // Merged work shows only in the full list, grouped by kind. The ref
    // drops the repo that the conversation works in.
    const linkedWork = details.getByRole("region", { name: "Linked work" });
    const merged = details.getByRole("link", { name: /#77 Cache tax rates/ });
    await expect(merged).toHaveCount(0);
    await linkedWork.getByRole("button", { name: /^All \d+$/ }).click();
    await expect(
      details
        .getByRole("region", { name: "Code changes" })
        .getByRole("link", { name: /#77 Cache tax rates/ }),
    ).toHaveAttribute("href", "https://github.com/getsentry/payments/pull/77");
    await details.getByRole("button", { name: "Back to details" }).click();
    await closeDetails.click();
    await expect(details).toBeHidden();
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: dashboard.baseURL,
    });
    const conversationUrl = page.url();

    await detailsButton.press("Enter");
    await expect(details).toBeVisible();
    await expect(detailsButton).toBeHidden();
    await expect(closeDetails).toBeFocused();
    await page
      .getByRole("button", { name: "Search transcript", exact: true })
      .click();
    await expect(page.getByPlaceholder("Search transcript…")).toBeVisible();
    await page.getByRole("button", { name: "Close search" }).click();
    await screenshot(page, "conversation-share-details");
    // Clipboard denial must show a failure and allow another attempt.
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        configurable: true,
        value: () =>
          Promise.reject(
            new DOMException("Clipboard denied", "NotAllowedError"),
          ),
      });
    });
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await page.getByRole("menuitem", { name: "Share", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Could not copy the link" }),
    ).toBeAttached();
    await page.evaluate(() =>
      Reflect.deleteProperty(navigator.clipboard, "writeText"),
    );
    await page.getByRole("menuitem", { name: "Copy failed — retry" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Link copied" }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      conversationUrl,
    );
    await page.getByRole("button", { name: "Close conversation menu" }).click();

    // Details show memory counts. The full list replaces details in place.
    const memories = details.getByText("Use pnpm for repository commands.");
    await expect(memories).toBeHidden();
    await details.getByRole("button", { name: /^Memories/ }).click();
    await expect(memories).toBeVisible();
    await expect(
      details.getByRole("heading", { name: "Memories" }),
    ).toBeVisible();
    await details.getByRole("button", { name: "Back to details" }).click();
    await expect(memories).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 900 });
    const sheet = page.getByRole("dialog", { name: "Conversation details" });
    await expect(sheet).toBeVisible();
    const sheetLinks = sheet.getByRole("region", { name: "Linked work" });
    await sheetLinks.getByRole("button", { name: /^All \d+$/ }).click();
    // The full list names the sheet.
    const sheetAll = page.getByRole("dialog", { name: "Linked work" });
    await expect(sheetAll.getByRole("link", { name: /#77 / })).toBeVisible();
    await sheetAll.getByRole("button", { name: "Back to details" }).click();
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(sheet).toBeHidden();
    await expect(details).toBeVisible();
    await expect(
      details.getByRole("button", { name: "Close conversation details" }),
    ).toBeFocused();
    await page.mouse.move(800, 600);
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await expect(detailsButton).toBeFocused();
    // With the `⋯` menu open, Escape closes the menu and leaves details open.
    await detailsButton.click();
    await expect(details).toBeVisible();
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Open event log", exact: true }),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Share", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("menuitem", { name: "Open event log", exact: true }),
    ).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Conversation menu" }),
    ).toBeFocused();
    await expect(details).toBeVisible();
    await closeDetails.click();
    await expect(details).toBeHidden();

    // A phone shows the menu as a bottom sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Conversation menu" }).click();
    const menuSheet = page.getByRole("dialog", {
      name: "Checkout latency triage",
    });
    await screenshot(page, "conversation-share-menu", { view: "mobile" });
    await menuSheet.getByRole("button", { name: "Share", exact: true }).click();
    await expect(
      menuSheet.getByRole("button", { name: "Link copied" }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      conversationUrl,
    );
    await menuSheet.getByRole("button", { name: "Cancel" }).click();
    await expect(menuSheet).toBeHidden();
    await page.setViewportSize({ width: 1600, height: 900 });

    // The summary stays available after the transcript expires.
    await expect(
      page.getByText(/PAYMENTS-42 contained 418 events\./).first(),
    ).toBeVisible();

    // The view that opened the Conversation stays marked in the pane, as
    // the list the page is in.
    await expect(
      page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Conversations", exact: true }),
    ).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("link", { name: "Plugins" })).toHaveCount(0);

    await detailsButton.click();
    await expect(details).toBeVisible();
    await page.getByRole("link", { name: "Back to Conversations" }).click();
    await openRow(list.getByRole("link", { name: /Direct Message/ }));
    // Each conversation opens with details beside the chat.
    await expect(details).toBeVisible();
    await expect(page.getByRole("note")).toContainText("Private conversation");
    // The viewer is not a participant, so the dock says why there is no
    // reply box.
    await expect(
      page.getByText("Only participants can reply to a private conversation."),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Continue this conversation" }),
    ).toHaveCount(0);
    // Only an Invite lets them in, so the menu offers no Join.
    await page.getByRole("button", { name: "Conversation menu" }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Share" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Join" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test("a reader of a public conversation joins it to reply", async ({
    page,
    dashboard,
  }) => {
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA456:1770025200.000700")}`,
    );
    const composer = page.getByRole("textbox", {
      name: "Continue this conversation",
    });
    const join = page.getByRole("button", { name: "Join", exact: true });
    // Only a Participant posts, so the dock offers Join instead.
    await expect(join).toBeVisible();
    await expect(composer).toHaveCount(0);

    const joined = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith("/participants/me") &&
        "subscribed" in response.request().postDataJSON(),
    );
    await join.click();
    expect((await joined).request().postDataJSON()).toEqual({
      subscribed: true,
    });
    await expect(composer).toBeVisible();
    await expect(join).toHaveCount(0);
  });

  test("lists only what can need the viewer, not the Watches", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:dashboard-qa")}`,
    );
    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    // The watched pull request is open, so it leads Linked work once. Its
    // Watch only informs, so details do not list it.
    await expect(
      details
        .getByRole("region", { name: "Linked work" })
        .getByRole("link", { name: /#21572/ }),
    ).toHaveCount(1);
    await expect(
      details.getByText(
        "Fix failing checks and address requested changes on the dashboard PR.",
      ),
    ).toHaveCount(0);
    // What blocks work leads. To-dos only inform, so they stay closed
    // after the linked work.
    await expect(details.getByRole("heading", { level: 3 })).toHaveText([
      "Needs you",
      "Agents",
      "Linked work",
    ]);
    await expect(
      details.getByRole("button", { name: /^To-dos\s*5$/ }),
    ).toBeVisible();
    await screenshot(page, "conversation-details-watched-linked-work");
  });

  test("lists To-dos with their owners behind a closed section", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA123:1770003600.000200")}`,
    );
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Conversation details",
    });
    // The overview shows only a count. A child agent's To-do stays out:
    // Agents shows that child.
    await expect(details.getByText("Confirm the rollback window")).toHaveCount(
      0,
    );
    await details.getByRole("button", { name: /^To-dos\s*3$/ }).click();
    const inGroup = (status: string, title: string) =>
      details
        .getByRole("region", { exact: true, name: status })
        .getByRole("listitem")
        .filter({ hasText: title });
    const rollback = inGroup("Not started", "Confirm the rollback window");
    // Each To-do names its owner before its notes. The viewer's own To-do
    // says "You".
    await expect(rollback).toContainText("You · Check the deploy calendar");
    await expect(
      inGroup("Done", "Pull the checkout traces").getByRole("img", {
        name: "Done",
      }),
    ).toBeVisible();
    await expect(details.getByText("Compare p95 with last week")).toHaveCount(
      0,
    );
    // The agent changes To-dos with its tools, so rows have no menu.
    await expect(details.getByRole("button", { name: /^Change / })).toHaveCount(
      0,
    );
    await screenshot(page, "conversation-details-todos", {
      lightTheme: true,
      target: details,
      view: "desktop",
    });
    await details.getByRole("button", { name: "Back to details" }).click();

    // A phone shows the same section in the details sheet.
    await page.setViewportSize({ height: 844, width: 390 });
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await conversationMenuRow(page, "Conversation details").click();
    const sheetLink = page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", { name: /^To-dos\s*3$/ });
    await sheetLink.scrollIntoViewIfNeeded();
    await expect(sheetLink).toBeInViewport();
    await screenshot(page, "conversation-details-todos", {
      lightTheme: true,
      view: "mobile",
    });
  });

  test("an Agents row menu archives the child", async ({ dashboard, page }) => {
    const parentId = "junior:internal:dashboard-qa:thread";
    const childId = "junior:internal:dashboard-qa:thread:nested";
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(parentId)}`,
    );
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Conversation details",
    });
    const child = details
      .getByRole("region", { exact: true, name: "Finished" })
      .getByRole("listitem")
      .filter({ hasText: "Recheck pin order in Safari" });
    const menu = child.getByRole("button", {
      name: "Change Recheck pin order in Safari",
    });
    // The child's run is done, so only the full list shows it, with a check.
    await details
      .getByRole("region", { exact: true, name: "Agents" })
      .getByRole("button", { name: /^All \d+$/ })
      .click();
    await expect(child.getByRole("img", { name: "Done" })).toBeVisible();

    await menu.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Archive"]);

    // Archive is for everyone, so it asks first.
    const archive = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url() === `${dashboard.baseURL}/api/conversations/archive`,
    );
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await page
      .getByRole("alertdialog", { name: "Archive for everyone?" })
      .getByRole("button", { name: "Archive" })
      .click();
    const archived = await archive;
    expect(archived.ok()).toBe(true);
    expect(archived.request().postDataJSON()).toMatchObject({
      applyToChildren: true,
      archived: true,
      conversations: [{ conversationId: childId }],
    });
    // An archived child stays listed, with nothing left to change and no
    // status.
    await expect(menu).toHaveCount(0);
    await expect(child).toBeVisible();
    await expect(child.getByRole("img", { name: anyStatus })).toHaveCount(0);
  });

  test("Needs you lists a child's Inbox items on its parent", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA456:1770028800.000900")}`,
    );
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Conversation details",
    });
    // A child's ask blocks its parent's work, so the parent shows it, with
    // the child's name. Details show the first three of the five items, and
    // the full list shows the rest.
    const needsYou = details.getByRole("region", { name: "Needs you" });
    await expect(needsYou.getByRole("listitem")).toHaveCount(3);
    await needsYou.getByRole("button", { exact: true, name: "All 5" }).click();
    await expect(
      details.getByRole("heading", { name: "Needs you" }),
    ).toBeVisible();
    await expect(
      details
        .getByRole("region", { name: "Needs you" })
        .getByRole("button", { name: /Rerun the failed canary runs/ }),
    ).toBeVisible();
    await details.getByRole("button", { name: "Back to details" }).click();
    const card = needsYou.getByRole("button", {
      name: /Pause canary rollouts/,
    });
    await expect(card).toContainText(
      /Question for you · Check the last ten Sentaur pipeline runs · /,
    );
    // The child keeps its row in Agents, waiting on the viewer.
    await expect(
      details
        .getByRole("region", { exact: true, name: "Agents" })
        .getByRole("listitem")
        .filter({ hasText: "Check the last ten Sentaur pipeline runs" })
        .getByRole("img", { name: "Needs input" }),
    ).toBeVisible();
    await card.click();
    await expect(
      page
        .getByRole("dialog")
        .getByText("Pause canary rollouts until #418 lands?"),
    ).toBeVisible();
  });

  test("a Dismiss in a Needs you dialog closes it before the server answers", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/inbox-items/*/actions", async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA456:1770028800.000900")}`,
    );
    const needsYou = page
      .getByRole("complementary", { exact: true, name: "Conversation details" })
      .getByRole("region", { name: "Needs you" });
    const card = needsYou.getByRole("button", {
      name: /Pause canary rollouts/,
    });
    await card.click();
    const dialog = page.getByRole("dialog");
    const dismissed = page.waitForRequest(
      (request) =>
        request.url().endsWith("/actions") && request.method() === "POST",
    );
    await dialog.getByRole("button", { exact: true, name: "Dismiss" }).click();
    await dismissed;
    await expect(dialog).toHaveCount(0);
    await expect(card).toHaveCount(0);

    const answer = page.waitForResponse((response) =>
      response.url().endsWith("/actions"),
    );
    release();
    expect((await answer).ok()).toBe(true);
    await expect(card).toHaveCount(0);
  });

  test("a failed action on the last item in Needs you opens it again with the error", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    let fail = false;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/inbox-items/*/actions", async (route) => {
      if (!fail) return route.fallback();
      await held;
      await route.fulfill({
        json: { error: "The rollout is locked." },
        status: 409,
      });
    });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("slack:CQA456:1770028800.000900")}`,
    );
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Conversation details",
    });
    await details
      .getByRole("region", { name: "Needs you" })
      .getByRole("button", { exact: true, name: "All 5" })
      .click();
    const cards = details
      .getByRole("region", { name: "Needs you" })
      .getByRole("button");
    const dialog = page.getByRole("dialog");
    for (let left = 5; left > 1; left -= 1) {
      await expect(cards).toHaveCount(left);
      await cards.first().click();
      await dialog
        .getByRole("button", { exact: true, name: "Dismiss" })
        .click();
      await expect(dialog).toHaveCount(0);
    }
    await expect(cards).toHaveCount(1);
    fail = true;
    await cards.first().click();
    await dialog.getByRole("button", { exact: true, name: "Dismiss" }).click();
    // The list is empty while the Dismiss runs, so details show again.
    await expect(dialog).toHaveCount(0);
    await expect(
      details.getByRole("button", { name: "Back to details" }),
    ).toHaveCount(0);

    release();
    await expect(dialog.getByText("The rollout is locked.")).toBeVisible();
  });

  test("on a phone, an Inbox item in the details opens in its own sheet", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize(mobile);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:questions-qa")}`,
    );
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await conversationMenuRow(page, "Conversation details").click();
    const details = page.getByRole("dialog", { name: "Conversation details" });
    await details
      .getByRole("region", { name: "Needs you" })
      .getByRole("button", { name: /Handle the negative invoices/ })
      .click();
    // The item does not open in place in the details, but over them.
    const item = page.getByRole("dialog", {
      name: "Handle the negative invoices",
    });
    await expect(item.getByRole("button", { name: "Skip them" })).toBeVisible();
    await expect(
      details.getByRole("button", { name: "Skip them" }),
    ).toHaveCount(0);
    await screenshot(page, "conversation-details-inbox-item", {
      lightTheme: true,
      view: "mobile",
    });

    // Back goes back to the details.
    await item.getByRole("button", { exact: true, name: "Back" }).click();
    await expect(item).toHaveCount(0);
    await expect(details).toBeVisible();
  });

  test("a Needs you card opens its Inbox item in a dialog that acting closes", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:questions-qa")}`,
    );
    const needsYou = page
      .getByRole("complementary", { exact: true, name: "Conversation details" })
      .getByRole("region", { name: "Needs you" });
    const card = needsYou.getByRole("button", {
      name: /Handle the negative invoices/,
    });
    await card.click();
    const item = page.getByRole("dialog", {
      name: "Handle the negative invoices",
    });
    await expect(item.getByRole("button", { name: "Skip them" })).toBeVisible();
    await item.getByRole("button", { exact: true, name: "Dismiss" }).click();
    await expect(item).toHaveCount(0);
    await expect(card).toHaveCount(0);
  });

  test("a review link opens the only Needs you item with its action", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:dashboard-qa")}?review=open`,
    );
    // A To do for you opens with its related links and Mark done.
    const item = page.getByRole("dialog", {
      name: "Approve the preview deploy",
    });
    await expect(
      item.getByRole("link", { name: /Dashboard QA preview/ }),
    ).toBeVisible();
    await item.getByRole("button", { exact: true, name: "Mark done" }).click();
    await expect(item).toHaveCount(0);
  });

  test("an Automation run names its Automation above the summary", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("scheduler:daily-ops-digest")}`,
    );
    const details = page.getByRole("complementary", {
      exact: true,
      name: "Conversation details",
    });
    await expect(
      details.getByRole("link", {
        exact: true,
        name: "Automation: Weekly project summary",
      }),
    ).toHaveAttribute("href", "/automations/scheduled-1");
    // Its full instruction stays on the Automation page.
    await expect(
      details.getByText(/Send the weekly project summary/),
    ).toHaveCount(0);
  });

  test("on a phone, memories and Tasks open one step deeper in the details sheet", async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize(mobile);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:dashboard-qa")}`,
    );
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await conversationMenuRow(page, "Conversation details").click();
    const details = page.getByRole("dialog", { name: "Conversation details" });
    const memoryCard = details.getByRole("button", { name: /^Memories/ });

    // Memories replace details in the sheet, with a way back.
    await memoryCard.click();
    const memories = page.getByRole("dialog", { name: "Memories" });
    await expect(
      memories.getByRole("button", { name: "Back to details" }),
    ).toBeVisible();
    await screenshot(page, "conversation-details-memories", {
      view: "mobile",
    });
    await memories.getByRole("button", { name: "Back to details" }).click();
    await expect(memoryCard).toBeVisible();

    // A Task opens over the details, and Back goes back to them.
    const reviewerRow = details
      .getByRole("region", { exact: true, name: "Agents" })
      .getByRole("button", { name: /^reviewer/ });
    await reviewerRow.click();
    const reviewer = page.getByRole("dialog", { name: "reviewer" });
    await expect(
      reviewer.getByRole("link", { name: "Open conversation" }),
    ).toBeVisible();
    await screenshot(page, "conversation-details-task", { view: "mobile" });
    await reviewer.getByRole("button", { exact: true, name: "Back" }).click();
    await expect(reviewer).toHaveCount(0);
    await expect(details).toBeVisible();

    // Its close button shuts the Task and the details together.
    await reviewerRow.click();
    await reviewer.getByRole("button", { name: "Close transcript" }).click();
    await expect(reviewer).toHaveCount(0);
    await expect(details).toHaveCount(0);
  });

  test("keeps memories out of the transcript and jumps to their Turn", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:dashboard-qa")}`,
    );

    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    await details.getByRole("button", { name: /^Memories/ }).click();
    const captured = details
      .getByRole("listitem")
      .filter({ hasText: "Use pnpm for repository commands." });
    await expect(captured).toBeVisible();
    await expect(captured.getByRole("img", { name: "Private" })).toBeVisible();
    // The transcript shows no memory chips or capture rows.
    await expect(page.getByText(/^(Captured|Recalled) \d+ memor/)).toHaveCount(
      0,
    );

    // A memory jump shows its Turn, even when a search hides that row.
    await page
      .getByRole("button", { name: "Search transcript", exact: true })
      .click();
    await page.getByPlaceholder("Search transcript…").fill("no such text");
    await details
      .getByRole("listitem")
      .filter({ hasText: "Dashboard transcript events should remain" })
      .getByRole("button", { name: "Go to message" })
      .click();
    const highlighted = page
      .getByLabel("Conversation transcript")
      .locator("[data-transcript-seq][data-highlighted]");
    await expect(highlighted).toBeInViewport();
    // The mark lasts a moment, so it can end between the desktop and the
    // mobile capture. Shoot after it ends.
    await expect(highlighted).toHaveCount(0);
    await screenshot(page, "conversation-memory-list");
  });
});
