import type { Page } from "@playwright/test";
import { desktop, screenshot } from "../screenshot";
import { expect, test } from "../test";
import { openThreadInApp } from "../harness";
import { mockThreadDetail } from "../mock-reports";

test.describe("new UI", () => {
  const CONVERSATION_ID = "slack:CQA456:1770021600.000600";

  const DOC_URL =
    "https://docs.google.com/document/d/1MockReleaseChecklist_0123456789/edit";

  async function withAnnotations(
    page: Page,
    extraAnnotations: unknown[],
  ): Promise<void> {
    await page.route(
      (url) =>
        url.pathname === `/api/threads/${encodeURIComponent(CONVERSATION_ID)}`,
      async (route) => {
        const detail = await mockThreadDetail(route);
        await route.fulfill({
          json: {
            ...detail,
            annotations: [...extraAnnotations, ...(detail.annotations ?? [])],
          },
        });
      },
    );
  }

  async function waitForResolvedLinks(page: Page): Promise<void> {
    for (const name of [
      /Release 4\.2 checklist/,
      /Release 4\.2 go\/no-go/,
      /Release 4\.2 metrics\.pdf/,
      /Release 4\.2 assets/,
      /#proj-release/,
      /Checkout 4\.2 launch demo/,
    ]) {
      await expect(page.getByRole("link", { name }).first()).toBeVisible();
    }
  }

  function linksParagraph(page: Page) {
    return page.locator("p", { hasText: "Deployment is ready." });
  }

  test("links to saved objects show as a titled link, a hover card, and a card", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(desktop);
    await page.route("**/api/images/payments-91-after**", (route) =>
      route.fulfill({ status: 404 }),
    );
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
    );
    const link = page
      .getByRole("paragraph")
      .filter({ hasText: "Opened the update pull request" })
      .getByRole("link", { name: "getsentry/junior#2201", exact: true });
    await expect(link).toHaveAttribute(
      "href",
      "https://github.com/getsentry/junior/pull/2201",
    );
    await expect(
      page.getByText("https://github.com/getsentry/junior/pull/2201"),
    ).toHaveCount(0);

    const card = page.getByRole("region", {
      name: "Pull request: Pin the release train to payments 4.2",
    });
    await expect(card).toBeVisible();
    await expect(card).toHaveCount(1);
    await expect(
      page.getByRole("link", {
        name: "Pin the release train to payments 4.2 (#91)",
      }),
    ).toBeVisible();
    const before = card.getByRole("img", { name: "Description image 1" });
    await expect(before).toHaveAttribute(
      "src",
      "/api/images/payments-91-before?w=320",
    );
    await expect(before).toHaveAttribute(
      "srcset",
      "/api/images/payments-91-before?w=320 1x, /api/images/payments-91-before?w=640 2x",
    );
    await expect(
      card.getByRole("img", { name: "Description image 2" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        before.evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);

    await waitForResolvedLinks(page);
    await page.getByRole("link", { name: "relay fix" }).hover();
    await expect(
      page.getByRole("region", { name: /getsentry\/relay#44/ }),
    ).toBeVisible();
    await screenshot(page, "conversation-object-links", {
      hover: true,
      lightTheme: true,
      view: "desktop",
    });
  });

  test("links without an Annotation resolve to plain links, a GitHub-style person, and a hover card", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(desktop);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
    );
    const link = page.getByRole("link", {
      name: "Investigate checkout latency",
      exact: true,
    });
    await expect(link).toHaveAttribute(
      "href",
      `https://junior.example.com/conversations/${encodeURIComponent("slack:CQA123:1770003600.000200")}`,
    );
    await waitForResolvedLinks(page);

    const paragraph = linksParagraph(page);
    const mention = paragraph.locator("[data-self-mention]");
    await expect(mention).toHaveCount(1);
    await expect(
      mention.getByRole("link", { name: "@Morgan Lee" }),
    ).toBeVisible();
    await expect(mention.locator("img")).toHaveCount(1);
    await expect(paragraph.locator("svg")).toHaveCount(0);
    await expect(paragraph.locator("img")).toHaveCount(1);
    await expect(paragraph).not.toContainText("·");
    await expect(paragraph).not.toContainText("Running");

    await link.hover();
    await expect(
      page.getByRole("region", {
        name: "Thread: Investigate checkout latency",
      }),
    ).toBeVisible();
    await screenshot(page, "conversation-resolved-object-links", {
      hover: true,
      lightTheme: true,
      view: "desktop",
    });
  });

  test("Sentry issue, Explore, trace, and event links each resolve to a link, a card, and a hover card", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(desktop);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
    );
    await test.step("a Sentry issue link resolves to a titled link and a hover card", async () => {
      await page.mouse.move(0, 0);
      const issue = page.getByRole("link", {
        exact: true,
        name: "TypeError: cart.total is undefined (JUNIOR-3ZK)",
      });
      await expect(issue).toHaveAttribute(
        "href",
        "https://acme.sentry.io/issues/JUNIOR-3ZK/",
      );
      await expect(
        page.getByText("https://acme.sentry.io/issues/JUNIOR-3ZK/"),
      ).toHaveCount(0);

      await waitForResolvedLinks(page);
      await issue.hover();
      const card = page.getByRole("region", {
        name: "Sentry issue: TypeError: cart.total is undefined",
      });
      for (const text of [
        "app/checkout.ts in submitOrder",
        "Morgan Lee",
        "High",
        "junior",
        "error, regressed",
      ]) {
        await expect(card).toContainText(text);
      }
      await expect(
        card.getByRole("figure", { name: "Events, last 24 hours" }),
      ).toBeVisible();
      await screenshot(page, "conversation-sentry-issue-link", {
        hover: true,
        lightTheme: true,
        view: "desktop",
      });
    });
    await test.step("a Sentry Explore link resolves to a titled link, a chart card, and a hover card", async () => {
      await page.mouse.move(0, 0);
      const url =
        "https://acme.sentry.io/explore/traces/?project=11&statsPeriod=24h";
      const link = linksParagraph(page).getByRole("link", {
        name: "p95(span.duration) by span.op (Explore traces)",
      });
      await expect(link).toHaveAttribute("href", url);
      const card = page.getByRole("region", {
        name: "Explore traces: p95(span.duration) by span.op",
      });
      await expect(card).toHaveCount(1);
      const chart = card.getByRole("figure", { name: "Last 24 hours" });
      await expect(chart).toBeVisible();
      for (const series of ["http.client", "db", "cache.get"]) {
        await expect(chart).toContainText(series);
      }
      await expect(card).not.toContainText("Range");
      await card.scrollIntoViewIfNeeded();
      await screenshot(page, "conversation-sentry-chart-card", {
        lightTheme: true,
        target: card,
        view: "desktop",
      });

      await waitForResolvedLinks(page);
      await link.hover();
      await expect(card).toHaveCount(2);
      await expect(
        card.nth(1).getByRole("figure", { name: "Last 24 hours" }),
      ).toBeVisible();
      await screenshot(page, "conversation-sentry-chart-link", {
        hover: true,
        lightTheme: true,
        view: "desktop",
      });
    });
    await test.step("a Sentry trace link resolves to a titled link, a waterfall card, and a hover card", async () => {
      await page.mouse.move(0, 0);
      const url =
        "https://acme.sentry.io/explore/traces/trace/a8c0e1b2d3f4a5b6c7d8e9f0a1b2c3d4/";
      const link = linksParagraph(page).getByRole("link", {
        name: "POST /api/checkout (a8c0e1b2)",
      });
      await expect(link).toHaveAttribute("href", url);
      const card = page.getByRole("region", {
        name: "Sentry trace: POST /api/checkout",
      });
      await expect(card).toHaveCount(1);
      for (const text of [
        "2.43 s",
        "186",
        "2 errors, 1 performance issue",
        "storefront, checkout-api, payments",
      ]) {
        await expect(card).toContainText(text);
      }
      const waterfall = card.getByRole("figure", { name: "Top-level spans" });
      await expect(waterfall.getByRole("listitem")).toHaveCount(8);
      await expect(waterfall).toContainText(
        "http.client POST https://payments.internal/charge",
      );
      await card.scrollIntoViewIfNeeded();
      await screenshot(page, "conversation-sentry-trace-card", {
        lightTheme: true,
        target: card,
        view: "desktop",
      });

      await waitForResolvedLinks(page);
      await link.hover();
      await expect(card).toHaveCount(2);
      await expect(
        card.nth(1).getByRole("figure", { name: "Top-level spans" }),
      ).toBeVisible();
      await screenshot(page, "conversation-sentry-trace-link", {
        hover: true,
        lightTheme: true,
        view: "desktop",
      });
    });
    await test.step("a Sentry event link resolves to a titled link, an event row, and a hover card", async () => {
      await page.mouse.move(0, 0);
      const url =
        "https://acme.sentry.io/projects/junior/events/7d3e9b1a5c2f4e8d9a0b6c1d2e3f4a5b/";
      const link = linksParagraph(page).getByRole("link", {
        name: "TypeError: cart.total is undefined (7d3e9b1a)",
      });
      await expect(link).toHaveAttribute("href", url);
      const card = page.getByRole("region", {
        name: "Sentry event: TypeError: cart.total is undefined",
      });
      await expect(card).toHaveCount(1);
      await expect(card).not.toContainText("junior@4.2.0");
      await card.scrollIntoViewIfNeeded();
      await screenshot(page, "conversation-sentry-event-card", {
        lightTheme: true,
        target: card,
        view: "desktop",
      });

      await waitForResolvedLinks(page);
      await link.hover();
      await expect(card).toHaveCount(2);
      const preview = card.nth(1);
      for (const text of [
        "Level",
        "error",
        "Project",
        "junior",
        "Release",
        "junior@4.2.0",
        "Environment",
        "production",
      ]) {
        await expect(preview).toContainText(text);
      }
      await expect(preview).toContainText(
        new Date(1770021650_000).toLocaleString("en-US", {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      );
      await screenshot(page, "conversation-sentry-event-link", {
        hover: true,
        lightTheme: true,
        view: "desktop",
      });
    });
  });

  test("Linked work shows a saved link's title only to a viewer who can open it", async ({
    page,
    dashboard,
  }) => {
    await page.setViewportSize(desktop);
    const now = new Date().toISOString();
    await withAnnotations(page, [
      {
        kind: "resource_link",
        key: "1MockReleaseChecklist_0123456789",
        label: DOC_URL,
        objectType: "document",
        plugin: "google",
        url: DOC_URL,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await openThreadInApp(page, dashboard.baseURL, CONVERSATION_ID);
    const linkedWork = page.getByTestId("conversation-side-panel");
    const showAll = linkedWork
      .getByRole("region", { name: "Linked work" })
      .getByRole("button", { name: /^All \d+$/ });
    await showAll.click();
    await expect(
      linkedWork.getByRole("link", { name: /Release 4\.2 checklist/ }),
    ).toBeVisible();
    await screenshot(page, "conversation-attached-linked-work", {
      lightTheme: true,
      view: "desktop",
    });

    await page.route(
      (url) => url.pathname === "/api/objects",
      (route) => route.fulfill({ json: { objects: [] } }),
    );
    await openThreadInApp(page, dashboard.baseURL, CONVERSATION_ID);
    await showAll.click();
    await expect(linkedWork.getByRole("link", { name: DOC_URL })).toBeVisible();
    await expect(linkedWork).not.toContainText("Release 4.2 checklist");
    await screenshot(page, "conversation-attached-linked-work-denied", {
      lightTheme: true,
      view: "desktop",
    });
  });

  test("one request asks for the cards of every link in a message", async ({
    page,
    dashboard,
  }) => {
    const personUrl = "https://junior.example.com/people/dev%40example.com";
    const conversationUrl = `https://junior.example.com/conversations/${encodeURIComponent("slack:CQA123:1770003600.000200")}`;
    await page.route(
      (url) =>
        url.pathname === `/api/threads/${encodeURIComponent(CONVERSATION_ID)}`,
      async (route) => {
        const text = JSON.stringify(await mockThreadDetail(route));
        const body = text.replace(
          "dev%40example.com picks up ",
          `dev%40example.com picks up\\n\\n${"More release notes.\\n\\n".repeat(80)}`,
        );
        await route.fulfill({ body, contentType: "application/json" });
      },
    );
    const requests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/objects") requests.push(url);
    });
    await openThreadInApp(page, dashboard.baseURL, CONVERSATION_ID);
    await expect(page.getByText("More release notes.").first()).toBeAttached();
    await expect(
      page
        .getByRole("link", {
          name: "Investigate checkout latency",
          exact: true,
        })
        .or(page.getByRole("link", { name: /Morgan Lee/ }))
        .first(),
    ).toBeVisible();

    const asked = requests.filter((url) =>
      url.searchParams
        .getAll("url")
        .some((link) => link === personUrl || link === conversationUrl),
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]!.searchParams.getAll("url")).toEqual(
      expect.arrayContaining([personUrl, conversationUrl]),
    );
  });

  test("a hover card opens only after a short delay", async ({
    page,
    dashboard,
  }) => {
    await page.clock.install();
    await page.setViewportSize(desktop);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
    );
    await waitForResolvedLinks(page);
    const link = linksParagraph(page).getByRole("link", {
      name: "Release 4.2 checklist",
    });
    const card = page.getByRole("region", {
      name: "Google Doc: Release 4.2 checklist",
    });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await link.hover();
    await page.clock.runFor(250);
    await expect(card).toBeHidden();
    await page.clock.runFor(200);
    await expect(card).toBeVisible();
  });
});
