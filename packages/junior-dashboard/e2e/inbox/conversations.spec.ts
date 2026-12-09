import { conversationMenuRow } from "../conversationMenu";
import type { Page } from "@playwright/test";
import { readClipboard } from "../clipboard";
import { withRequestedMailbox, waitForOutlineRead } from "../harness";
import { expectRequestBudget } from "../request-budget";
import { expect, test } from "../test";
import { screenshot } from "../screenshot";
import { mockConversationDetail } from "../mock-reports";
import { NOW_MS } from "../../src/mock-reporting/fixtures";

test.describe("new UI", () => {
  const ACTIVE_CONVERSATION_ID = "slack:CQA123:1770003600.000200";
  const FINISHED_CONVERSATION_ID = "slack:CQA777:1770014400.000500";

  async function openActiveConversation(page: Page, baseURL: string) {
    await page.goto(
      `${baseURL}/conversations/${encodeURIComponent(ACTIVE_CONVERSATION_ID)}`,
    );
    await expect(
      page.getByRole("heading", {
        name: "Investigate checkout latency",
        exact: true,
      }),
    ).toBeVisible();
  }

  test("records loaded conversation views", async ({ page, dashboard }) => {
    let releaseFeed: (() => void) | undefined;
    const feedPending = new Promise<void>((resolve) => {
      releaseFeed = resolve;
    });
    await page.route(
      (url) => url.pathname === "/api/conversations",
      async (route) => {
        await feedPending;
        await route.fallback();
      },
    );
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`, {
      waitUntil: "domcontentloaded",
    });
    const list = page.getByRole("region", {
      exact: true,
      name: "Conversations",
    });
    await expect(list.getByText("Loading", { exact: true })).toBeAttached();
    releaseFeed?.();
    await expect(
      list.getByRole("link", { name: /Checkout latency triage/ }).first(),
    ).toBeVisible();
    await screenshot(page, "conversations");

    // "+" opens the composer, which takes focus.
    await page.getByRole("button", { name: "New conversation" }).click();
    await expect(
      page.getByRole("heading", { name: "What do you need?", exact: true }),
    ).toBeVisible();
    const composer = page.getByLabel("Start a conversation");
    await expect(composer).toBeFocused();
    await screenshot(page, "conversation-create-focused");
  });

  test("keeps the sidebar choice and width after a reload", async ({
    page,
    dashboard,
  }) => {
    await openActiveConversation(page, dashboard.baseURL);
    const conversationList = page.getByRole("navigation", { name: "Primary" });
    const hideList = page.getByRole("button", { name: "Hide sidebar" });
    await expect(conversationList).toBeVisible();
    await expect(hideList).toHaveAttribute("aria-expanded", "true");
    await hideList.click();
    await expect(conversationList).toBeHidden();
    const showList = page.getByRole("button", { name: "Show sidebar" });
    await expect(showList).toHaveAttribute("aria-expanded", "false");
    await expect(showList).toBeFocused();

    await page.reload();
    await expect(showList).toBeVisible();
    await expect(conversationList).toBeHidden();
    await showList.press("Enter");
    await expect(conversationList).toBeVisible();
    await expect(hideList).toBeFocused();

    await page.reload();
    await expect(hideList).toBeVisible();
    await expect(conversationList).toBeVisible();

    const resizeList = page.getByRole("separator", {
      name: "Resize sidebar",
    });
    const listSize = async () =>
      Number(await resizeList.getAttribute("aria-valuenow"));
    const startSize = await listSize();
    await resizeList.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(listSize).toBeGreaterThan(startSize);
    const resizedSize = await listSize();
    const outlineRead = waitForOutlineRead(page, ACTIVE_CONVERSATION_ID);
    await page.reload();
    await expect(conversationList).toBeVisible();
    // The saved width rounds to whole pixels.
    await expect.poll(listSize).toBeCloseTo(resizedSize, 0);
    await outlineRead;
  });

  test("keeps the details panel width and usage after a reload", async ({
    page,
    dashboard,
  }) => {
    await openActiveConversation(page, dashboard.baseURL);
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    await expect(details).toBeVisible();
    const resizeDetails = page.getByRole("separator", {
      name: "Resize details panel",
    });
    // The separator reports the transcript share, which grows as details shrink.
    const transcriptSize = async () =>
      Number(await resizeDetails.getAttribute("aria-valuenow"));
    const startTranscriptSize = await transcriptSize();
    await resizeDetails.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(transcriptSize).toBeGreaterThan(startTranscriptSize);
    const resizedTranscriptSize = await transcriptSize();
    // Details stay open after a reload because the reader opened them.
    await page.reload();
    await expect(details).toBeVisible();
    // The saved width rounds to whole pixels.
    await expect.poll(transcriptSize).toBeCloseTo(resizedTranscriptSize, 0);
    // The cost opens Usage in place of the details, with a way back.
    const usage = details.getByRole("button", { name: /^\$/ });
    const modelBreakdown = details.getByRole("table", { name: "Model" });
    await expect(modelBreakdown).toBeHidden();
    await usage.click();
    await expect(modelBreakdown).toBeVisible();
    await details.getByRole("button", { name: "Back to details" }).click();
    await expect(modelBreakdown).toBeHidden();
    await expect(usage).toBeVisible();
  });

  test("turn context takes the details panel and gives it back", async ({
    page,
    dashboard,
  }) => {
    await openActiveConversation(page, dashboard.baseURL);
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    await expect(details).toBeVisible();
    const contextAction = page.getByRole("button", {
      name: "View turn context",
    });
    await contextAction.scrollIntoViewIfNeeded();
    await contextAction.focus();
    await page.keyboard.press("Enter");
    const contextPanel = page.getByRole("complementary", {
      name: "Turn context",
      exact: true,
    });
    await expect(
      contextPanel.getByRole("heading", { name: "Recalled memories" }),
    ).toBeVisible();
    await expect(
      contextPanel.getByRole("link", {
        name: /Checkout latency after payments-v42/,
      }),
    ).toBeVisible();
    await expect(details).toBeHidden();
    await expect(contextAction).toHaveAttribute("aria-expanded", "true");
    await expect(contextAction).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(contextPanel).toBeHidden();
    await expect(details).toBeVisible();
    await expect(contextAction).toBeFocused();
    // A mouse open must not leave the tooltip open to take the first Escape.
    await contextAction.hover();
    await expect(
      page.getByText("View turn context", { exact: true }),
    ).toBeVisible();
    await contextAction.click();
    await expect(contextPanel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(contextPanel).toBeHidden();
    await contextAction.click();
    await expect(contextPanel).toBeVisible();
    await contextAction.click();
    await expect(contextPanel).toBeHidden();
    await expect(details).toBeVisible();
    await details
      .getByRole("button", { name: "Close conversation details", exact: true })
      .click();
    await expect(details).toBeHidden();
    // Small screens show the same panel as a sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await contextAction.click();
    const contextSheet = page.getByRole("dialog", {
      name: "Turn context",
      exact: true,
    });
    await expect(
      contextSheet.getByRole("heading", { name: "Recalled memories" }),
    ).toBeVisible();
    await contextSheet
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(contextSheet).toBeHidden();
    await expect(contextAction).toBeFocused();
    await screenshot(page, "conversation-detail");
  });

  test("reuses the conversation feed after window focus", async ({
    page,
    dashboard,
  }) => {
    let requests = 0;
    await page.route(
      (url) => url.pathname === "/api/conversations",
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.fallback();
          return;
        }
        const pathname = new URL(route.request().url()).pathname;
        if (pathname !== "/api/conversations") {
          await route.fallback();
          return;
        }
        requests += 1;
        await route.fallback();
      },
    );

    await expectRequestBudget(
      page,
      async () => {
        await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
        await expect(
          page
            .getByRole("region", { exact: true, name: "Conversations" })
            .getByRole("link", { name: /Checkout latency triage/ })
            .first(),
        ).toBeVisible();
      },
      // One of them reads the viewer's Spaces for the pane.
      { requests: 9, serialRounds: 2 },
    );
    expect(requests).toBe(1);

    // The versions poll checks the feed's token on focus, so even a stale
    // feed does not read again by itself. Fail if another list fetch starts.
    await page.clock.setFixedTime(NOW_MS + 31_000);
    const extraFeedFetch = page
      .waitForRequest(
        (request) => {
          if (request.method() !== "GET") return false;
          return new URL(request.url()).pathname === "/api/conversations";
        },
        { timeout: 500 },
      )
      .then(() => true)
      .catch(() => false);

    await page.evaluate(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });

    expect(await extraFeedFetch).toBe(false);
    expect(requests).toBe(1);
  });

  test("loads a finished conversation within its request budget", async ({
    page,
    dashboard,
  }) => {
    // A running Conversation polls every 2 seconds, so a slow load would
    // count a poll. Measure a finished one, which does not poll its detail.
    await expectRequestBudget(
      page,
      async () => {
        await page.goto(
          `${dashboard.baseURL}/conversations/${encodeURIComponent(FINISHED_CONVERSATION_ID)}`,
        );
        await expect(
          page.getByRole("heading", {
            name: "Deployment investigation failed",
            exact: true,
          }),
        ).toBeVisible();
      },
      // One of them reads the viewer's Spaces for the pane.
      { requests: 9, serialRounds: 1 },
    );
  });

  test("reads the card of each link once, for rows near the screen", async ({
    page,
    dashboard,
  }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/objects") {
        asked.push(...url.searchParams.getAll("url"));
      }
    });
    const repeated = () => asked.filter((url, at) => asked.indexOf(url) !== at);
    // A link in the text of a row below the fold. The server reads the
    // cards of a row's Annotations, so only text links come here.
    const below = "https://code.example.com/acme/checkout/pull/5378";
    const firstRead = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/objects",
    );
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);
    await firstRead;
    // A row's links and the links in its summary share one read.
    expect(repeated()).toEqual([]);
    expect(asked).not.toContain(below);

    const belowRead = page.waitForResponse((response) =>
      new URL(response.url()).searchParams
        .getAll("url")
        .some((url) => url === below),
    );
    await page
      .getByRole("region", { exact: true, name: "Conversations" })
      .getByRole("link", { name: /Inbox comfortable rows pass/ })
      .first()
      .scrollIntoViewIfNeeded();
    await belowRead;
    expect(repeated()).toEqual([]);
  });

  test("keeps cached conversation and draft available through reconnect", async ({
    context,
    page,
    dashboard,
  }) => {
    const conversationId = "slack:CQA123:1770003600.000200";
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(conversationId)}`,
    );
    const heading = page.getByRole("heading", {
      name: "Investigate checkout latency",
    });
    await expect(heading).toBeVisible();

    await context.setOffline(true);
    await expect(
      page.getByText("You’re offline. Drafts stay on this device."),
    ).toBeVisible();
    await expect(heading).toBeVisible();

    const composer = page.getByLabel("Continue this conversation");
    await composer.fill("Keep this draft through reconnect");
    await expect(page.getByText(/Connect to send/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

    await context.setOffline(false);
    await expect(
      page.getByText("You’re offline. Drafts stay on this device."),
    ).toBeHidden();
    await expect(composer).toHaveText("Keep this draft through reconnect", {
      useInnerText: true,
    });
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  test("shows the repo name on linked work tags on mobile", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 844, width: 390 });
    await page.goto(`${dashboard.baseURL}/inbox?view=conversations`);

    const conversation = page.getByRole("listitem").filter({
      has: page.getByRole("link", { name: /Checkout latency triage/ }),
    });
    await expect(conversation).toBeVisible();
    // Mobile shows the first linked work tag.
    await expect(
      conversation.getByText("payments", { exact: true }).first(),
    ).toBeVisible();
  });

  test("collapses long pending message stacks", async ({ page, dashboard }) => {
    const conversationId = "slack:CQA123:1770003600.000200";
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(conversationId)}`,
    );
    const pending = page.getByLabel("Pending messages");
    await expect(pending).toBeVisible();
    await expect(
      pending.getByRole("button", { name: "7 queued messages", exact: true }),
    ).toBeVisible();
    await expect(
      pending.getByText("Also check the canary traffic from the last deploy."),
    ).toBeHidden();

    await page.setViewportSize({ height: 1050, width: 1600 });
    await expect(
      pending.getByText("Also check the canary traffic from the last deploy."),
    ).toBeVisible();
    await expect(
      pending.getByText(
        "Keep the reply here. I will paste the dashboard link next.",
      ),
    ).toBeVisible();
    const expand = pending.getByRole("button", {
      name: "3 more queued messages",
    });
    await expect(expand).toBeVisible();
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(pending.getByText("Fifth queued message.")).toBeHidden();

    await expand.click();
    await expect(
      pending.getByRole("button", { name: "Show fewer queued messages" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(pending.getByText("Fifth queued message.")).toBeVisible();
    await expect(pending.getByText("Seventh queued message.")).toBeVisible();

    await pending
      .getByRole("button", { name: "Show fewer queued messages" })
      .click();
    await expect(
      pending.getByRole("button", { name: "3 more queued messages" }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(pending.getByText("Fifth queued message.")).toBeHidden();
  });

  test("scrolls long conversation and transcript panes independently", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ height: 800, width: 1440 });
    const generatedAt = "2026-06-12T00:00:00.000Z";
    const conversations = Array.from({ length: 40 }, (_, index) => ({
      conversationId: `long-${index}`,
      cumulativeDurationMs: 1_000 + index,
      displayTitle: `Conversation ${String(index + 1).padStart(2, "0")}`,
      kind: "thread",
      lastProgressAt: generatedAt,
      lastSeenAt: generatedAt,
      startedAt: generatedAt,
      isParticipant: true,
      status: "done",
      turnActive: false,
      surface: "internal",
    }));

    await page.route(
      (url) => url.pathname === "/api/conversations",
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.fallback();
          return;
        }
        const pathname = new URL(route.request().url()).pathname;
        if (pathname !== "/api/conversations") {
          await route.fallback();
          return;
        }
        await route.fulfill({
          json: {
            conversations,
            generatedAt,
            source: "conversation_index",
          },
        });
      },
    );
    await page.route(
      "**/api/conversations/long-0/queued-messages",
      async (route) => {
        await route.fulfill({
          json: { conversationId: "long-0", generatedAt, messages: [] },
        });
      },
    );
    await page.route("**/api/conversations/long-0*", async (route) => {
      await route.fulfill({
        json: withRequestedMailbox(route, {
          ...conversations[0]!,
          displayTitle: "Long transcript",
          generatedAt,
          eventHistory: { status: "available" },
          isParticipant: true,
          events: Array.from({ length: 60 }, (_, index) => ({
            createdAt: new Date(
              Date.parse(generatedAt) + index * 1_000,
            ).toISOString(),
            data: {
              type: "message",
              messageId: `message-${index + 1}`,
              role: index % 2 === 0 ? "user" : "assistant",
              text: `Transcript message ${index + 1} with enough content to occupy a visible row.`,
            },
            seq: index,
          })),
        }),
      });
    });

    await page.goto(`${dashboard.baseURL}/conversations/long-0`);
    await expect(
      page.getByRole("heading", { name: "Long transcript" }),
    ).toBeVisible();

    const transcript = page.getByLabel("Conversation transcript");
    const geometry = await page.evaluate(() => ({
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: document.documentElement.clientHeight,
    }));
    expect(geometry.documentHeight).toBeLessThanOrEqual(
      geometry.viewportHeight,
    );
    await expect
      .poll(() =>
        transcript.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      )
      .toBe(true);
    expect(
      await transcript.evaluate(
        (element) =>
          element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
      ),
    ).toBe(true);
    await transcript.evaluate((element) => {
      element.scrollTop = 320;
    });
    expect(await transcript.evaluate((element) => element.scrollTop)).toBe(320);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // The list scrolls in its own pane too.
    await page.getByRole("link", { name: "Back to Conversations" }).click();
    const conversationList = page
      .getByRole("region", { exact: true, name: "Conversations" })
      .locator(".overflow-y-auto")
      .first();
    await expect
      .poll(() =>
        conversationList.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      )
      .toBe(true);
    await conversationList.evaluate((element) => {
      element.scrollTop = 240;
    });
    expect(
      await conversationList.evaluate((element) => element.scrollTop),
    ).toBe(240);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("shows personal spend and groups profile and session actions", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${dashboard.baseURL}/inbox`);

    const primary = page.getByRole("navigation", { name: "Primary" });
    const trigger = page.getByRole("button", {
      name: /^Open profile menu for Dashboard User\./,
    });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();

    const popover = page.locator("#profile-popover");
    await expect(popover.getByText("dev@example.com")).toBeVisible();
    // Each spend total opens the viewer's usage for its window.
    await expect(
      popover.getByRole("menuitem", {
        name: "Model spend, last 7 days: $0.46",
      }),
    ).toHaveAttribute("href", "/people/dev%40example.com?range=7d#usage");
    await expect(
      popover.getByRole("menuitem", {
        name: "Model spend, last 30 days: $0.46",
      }),
    ).toHaveAttribute("href", "/people/dev%40example.com?range=30d#usage");
    await expect(
      popover.getByRole("menuitem", { name: "My profile" }),
    ).toHaveAttribute("href", "/people/dev%40example.com");
    await expect(
      popover.getByRole("menuitem", { name: "Settings", exact: true }),
    ).toHaveAttribute("href", "/settings");
    // Low-traffic pages live here instead of the primary nav. Code has its
    // own row in the pane.
    await expect(
      popover.getByRole("menuitem", { name: "Code", exact: true }),
    ).toHaveCount(0);
    await expect(
      popover.getByRole("menuitem", { name: "System", exact: true }),
    ).toHaveAttribute("href", "/system");
    await expect(primary.getByRole("link", { name: /^System$/ })).toHaveCount(
      0,
    );
    await expect(
      popover.getByRole("menuitem", { name: "Log out" }),
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    const signOutRequest = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/auth/sign-out") &&
        request.method() === "POST",
    );
    // Sign-out reloads the page. Wait for the reload, so the test does not end
    // while the document request is in flight.
    const reloaded = page.waitForEvent("load");
    await page.getByRole("menuitem", { name: "Log out" }).click();
    // Better Auth returns 415 for a sign-out body without a JSON content type.
    expect((await signOutRequest).headers()["content-type"]).toBe(
      "application/json",
    );
    await reloaded;
  });

  test.describe("keeps a hover-opened profile menu open on click", () => {
    test.use({ controlTimers: true });

    test("after the hover pause", async ({ page, dashboard }) => {
      await page.goto(`${dashboard.baseURL}/inbox`);
      const trigger = page.getByRole("button", {
        name: /^(Open|Close) profile menu for Dashboard User/,
      });
      await trigger.hover();
      await expect(page.locator("#profile-popover")).toBeVisible();
      // Pass Base UI's 500ms window that keeps a hover-opened popover open.
      await page.clock.fastForward(600);
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
    });
  });

  test("inspects and copies a child agent transcript", async ({
    context,
    page,
    dashboard,
  }) => {
    const childConversationId = "junior:internal:dashboard-qa:advisor-plan";
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: dashboard.baseURL,
    });
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("internal:dashboard-qa")}`,
    );

    await expect(
      page.getByRole("heading", { name: "Dashboard QA edge cases" }),
    ).toBeVisible();
    // The Tasks of a Turn sit under its reply, one chip each with its status.
    const planner = page.getByRole("button", {
      name: "Open Review the dashboard plan transcript (completed)",
    });
    const reviewer = page.getByRole("button", {
      name: "Open reviewer transcript (blocked)",
    });
    await expect(planner).toBeVisible();
    await expect(reviewer).toBeVisible();
    // The chip already shows the result, so its Event row does not render.
    await expect(
      page.getByText('Child agent "reviewer" is blocked.'),
    ).toBeHidden();
    await screenshot(page, "conversation-child-agents");

    // Details list Tasks in Agents with their own state. A blocked Task
    // names why, from the update that the transcript hides.
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    const details = page.getByRole("complementary", {
      name: "Conversation details",
      exact: true,
    });
    const work = details.getByRole("region", { exact: true, name: "Agents" });
    await expect(work.getByRole("button", { name: /^reviewer/ })).toContainText(
      "The reviewer needs access to the dashboard repository.",
    );
    await work.getByRole("button", { name: /^All \d+$/ }).click();
    await expect(
      details.getByRole("button", { name: "Done Review the dashboard plan" }),
    ).toBeVisible();
    await screenshot(page, "conversation-subagents");
    // A row opens the same Task transcript drawer as the transcript row.
    await details.getByRole("button", { name: /^reviewer/ }).click();
    const reviewerDrawer = page.getByRole("dialog", { name: "reviewer" });
    await expect(
      reviewerDrawer.getByText("blocked", { exact: true }),
    ).toBeVisible();
    await expect(
      reviewerDrawer.getByRole("link", { name: "Open conversation" }),
    ).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent("junior:internal:dashboard-qa:advisor-review")}`,
    );
    await page.keyboard.press("Escape");
    await expect(reviewerDrawer).toBeHidden();
    // The docked panel stays open beside the drawer.
    await expect(details).toBeVisible();

    await planner.click();

    const drawer = page.getByRole("dialog", {
      name: "Review the dashboard plan",
    });
    await expect(
      drawer.getByRole("heading", { name: "Review the dashboard plan" }),
    ).toBeVisible();
    await screenshot(page, "conversation-child-agent-drawer");
    await expect(
      drawer.getByRole("link", { name: "Open conversation" }),
    ).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent(childConversationId)}`,
    );
    const copy = drawer.getByRole("button", { name: "Copy as Markdown" });
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect(drawer.getByRole("button", { name: "Copied" })).toBeVisible();
    const markdown = await readClipboard(page);
    expect(markdown).toContain("# Advisor review");
    expect(markdown).toContain("Review the dashboard plan before editing.");
    expect(markdown).toContain("Review complete; no blocking issues found.");
    await expect(
      drawer.getByText("Review complete; no blocking issues found."),
    ).toBeVisible();
    const reply = drawer
      .getByRole("article")
      .filter({ hasText: "Review complete; no blocking issues found." });
    await reply.hover();
    await reply.getByRole("button", { name: "Copy message" }).click();
    await expect(reply.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await readClipboard(page)).toBe(
      "Review complete; no blocking issues found.",
    );
    await reply.getByRole("button", { name: "Copy link to message" }).click();
    expect(await readClipboard(page)).toBe(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(childConversationId)}?message=${encodeURIComponent(`${childConversationId}:output`)}`,
    );

    // Its input is a Parent message, so it shows as a message from the
    // parent, like every other message between agents.
    await expect(
      drawer.getByRole("group", { name: /^Message from / }),
    ).toContainText("Review the dashboard plan before editing.");

    // The shortcut searches the drawer's transcript, not the page behind it.
    await page.keyboard.press("ControlOrMeta+f");
    await expect(
      drawer.getByRole("searchbox", { name: "Search transcript" }),
    ).toBeFocused();
    await expect(
      page.getByRole("searchbox", { name: "Search transcript" }),
    ).toHaveCount(1);
    // Escape closes only the search, not the drawer.
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("searchbox", { name: "Search transcript" }),
    ).toHaveCount(0);
    await expect(drawer).toBeVisible();

    await drawer.getByRole("button", { name: "Event log" }).click();
    const entry = drawer.getByRole("button", {
      name: "Event 0: message",
      exact: true,
    });
    await entry.click();
    const eventDetails = page.getByRole("dialog", {
      name: "Event details",
      exact: true,
    });
    await expect(
      eventDetails.getByRole("region", { name: "Message", exact: true }),
    ).toContainText("Review the dashboard plan before editing.");
    await page.keyboard.press("Escape");
    await expect(eventDetails).toBeHidden();
    await expect(drawer).toBeVisible();
    await expect(entry).toBeFocused();
    // A resize mounts the details sheet below the drawer without taking focus.
    await page.setViewportSize({ height: 844, width: 390 });
    await expect(drawer).toBeVisible();
    await expect(
      page.locator('[data-dashboard-modal][aria-label="Conversation details"]'),
    ).toBeAttached();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(entry).toBeFocused();

    // A child uses its root's pin, so its own page cannot pin, even for a
    // participant of the root. The QA root has none, so mark the viewer as one.
    const childDetailPath = `/api/conversations/${encodeURIComponent(childConversationId)}`;
    await page.route(
      (url) => url.pathname === childDetailPath,
      async (route) => {
        await route.fulfill({
          json: {
            ...(await mockConversationDetail(route)),
            isParticipant: true,
          },
        });
      },
    );
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(childConversationId)}`,
    );
    await page.getByRole("button", { name: "Conversation menu" }).click();
    await expect(conversationMenuRow(page, "Pin")).toBeDisabled();
  });

  test("rates a Junior Reply once, with time to change it", async ({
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
    const open = () =>
      page.goto(
        `${dashboard.baseURL}/conversations/${encodeURIComponent(ACTIVE_CONVERSATION_ID)}`,
      );
    const transcript = page.getByLabel("Conversation transcript");
    const good = transcript.getByRole("button", { name: "Good reply" });
    const bad = transcript.getByRole("button", { name: "Bad reply" });

    // Good waits before it sends. The reader can clear it or switch to Bad,
    // and a mistaken Bad can switch back to Good.
    await page.clock.install();
    await open();
    await good.hover();
    await good.click();
    await good.click();
    await expect(good).toHaveAttribute("aria-pressed", "false");
    await good.click();
    await bad.click();
    const why = page.getByRole("dialog", { name: "What went wrong?" });
    await expect(why).toBeVisible();
    await expect(good).toHaveAttribute("aria-pressed", "false");
    await good.click();
    await expect(why).toHaveCount(0);
    await expect(good).toHaveAttribute("aria-pressed", "true");
    expect(feedback).toHaveLength(0);
    await page.clock.runFor(5000);
    await expect(bad).toHaveCount(0);
    await good.click();
    await expect.poll(() => feedback.length).toBe(1);
    expect(feedback[0]).toMatchObject({
      contexts: {
        feedback: {
          contact_email: "dev@example.com",
          message: "Good reply",
          name: "Dashboard User",
        },
      },
    });

    // Leaving the Conversation sends a pending Good at once.
    await open();
    await good.hover();
    await good.click();
    await page.getByRole("link", { name: /^Back to/ }).click();
    await expect.poll(() => feedback.length).toBe(2);
    await open();

    // Bad asks for an optional comment. Escape sends nothing.
    await bad.hover();
    await bad.click();
    await expect(why.getByRole("textbox", { name: "Comment" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(why).toHaveCount(0);
    await expect(bad).toHaveAttribute("aria-pressed", "false");
    await bad.click();
    await why
      .getByRole("textbox", { name: "Comment" })
      .fill("It read the wrong repo");
    await why.getByRole("button", { name: "Send" }).click();
    await expect(bad).toHaveAttribute("aria-pressed", "true");
    await expect(bad).toBeFocused();
    await expect(good).toHaveCount(0);
    await expect.poll(() => feedback.length).toBe(3);
    expect(feedback[2]).toMatchObject({
      contexts: { feedback: { message: "Bad reply: It read the wrong repo" } },
      tags: { "app.reply.rating": "bad" },
    });
  });

  test("shows the breadcrumb of a Task page", async ({ page, dashboard }) => {
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent("junior:internal:dashboard-qa:advisor-plan")}`,
    );

    await expect(
      page.getByRole("heading", { name: "Review the dashboard plan" }),
    ).toBeVisible();
    // A Task page keeps its agent label as its title.
    const tree = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(
      tree.getByRole("link", { name: "Dashboard QA edge cases" }),
    ).toHaveAttribute(
      "href",
      `/conversations/${encodeURIComponent("internal:dashboard-qa")}`,
    );
    await expect(
      tree.getByRole("heading", { name: "Review the dashboard plan" }),
    ).toBeVisible();
    await expect(
      page.getByText("Review complete; no blocking issues found."),
    ).toBeVisible();
    await screenshot(page, "conversation-child-agent-page");

    // Each visit reads the outline of its Conversation.
    const outlineRead = waitForOutlineRead(page, "internal:dashboard-qa");
    await tree.getByRole("link", { name: "Dashboard QA edge cases" }).click();
    await expect(
      page.getByRole("heading", { name: "Dashboard QA edge cases" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumb" }),
    ).toHaveCount(0);
    await outlineRead;
  });
});
