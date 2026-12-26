import { LIST_NOW, automationReport } from "../automation-fixture";
import { automationAlert, license, mockInboxItems } from "./inbox-fixture";
import { mockAutomationCollection } from "../../src/mock-reporting/automation-collection";
import { NOW } from "../../src/mock-reporting/fixtures";
import { expect, test } from "../test";
import { screenshot } from "../screenshot";

test.describe("new UI", () => {
  test("pages the Automations list as it scrolls", async ({
    page,
    dashboard,
  }) => {
    await page.clock.setFixedTime(LIST_NOW);
    const weekly = automationReport.automations[0]!;
    const collection = {
      ...automationReport,
      automations: [
        ...automationReport.automations,
        ...Array.from({ length: 117 }, (_, index) => ({
          ...weekly,
          id: `scheduled-extra-${index}`,
          lastRunAt: new Date(
            LIST_NOW.getTime() - (index + 30) * 3_600_000,
          ).toISOString(),
          title: `Weekly summary ${String(index).padStart(3, "0")}`,
        })),
      ],
    };
    const requests: URLSearchParams[] = [];
    await page.route(/\/api\/automations(?:\?.*)?$/, (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("sort") === "activity") requests.push(params);
      return route.fulfill({
        json: mockAutomationCollection(collection, params),
      });
    });
    await page.goto(`${dashboard.baseURL}/automations`);
    const main = page.getByRole("main");
    const rows = main.getByRole("link", { name: /^Open automation: / });
    await expect(rows).toHaveCount(50);
    expect(Object.fromEntries(requests[0]!)).toMatchObject({
      pageSize: "50",
      scope: "mine",
      sort: "activity",
    });
    expect(requests[0]!.has("cursor")).toBe(false);
    await expect(rows.first()).toHaveText("Weekly project summary");
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(100);
    expect(requests.at(-1)!.get("cursor")).toBe("50");
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(119);
    await expect(rows.last()).toHaveText("Weekly summary 116");
    await expect(main.getByRole("status")).toHaveCount(0);
  });

  test("expands a row in place", async ({ page, dashboard }) => {
    await page.clock.setFixedTime(LIST_NOW);
    const weekly = automationReport.automations[0]!;
    await page.route(/\/api\/automations(?:\?.*)?$/, (route) =>
      route.fulfill({
        json: mockAutomationCollection(
          automationReport,
          new URL(route.request().url()).searchParams,
        ),
      }),
    );
    const summaryReads: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (/^\/api\/automations\/scheduled-1(?:\/executions)?$/.test(pathname))
        summaryReads.push(pathname);
    });
    await page.goto(`${dashboard.baseURL}/automations`);
    const main = page.getByRole("main");
    const rows = main.getByRole("link", { name: /^Open automation: / });
    await expect(rows.first()).toHaveText("Weekly project summary");

    const card = main.locator('[data-automation-id="scheduled-1"]');
    const details = main.getByRole("region", {
      name: "Weekly project summary: details",
    });
    const toggle = main.getByRole("button", {
      name: "Details: Weekly project summary",
      exact: true,
    });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await card.getByText(weekly.destination.label, { exact: true }).click();
    await expect(card).toHaveAttribute("data-expanded", "true");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(details).toContainText("Schedule");
    await expect(details).toContainText("Next run");
    await expect(details).toContainText(
      new RegExp(`Owner.*You.*Destination${weekly.destination.label}`),
    );
    await expect(
      details
        .getByRole("list", { name: "Last runs of Weekly project summary" })
        .getByRole("listitem"),
    ).toHaveCount(Math.min(5, weekly.recentRuns.length));
    await expect(
      details.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(
      details.getByRole("link", { name: "Open automation", exact: true }),
    ).toHaveAttribute("href", "/automations/scheduled-1");
    await screenshot(page, "automations-expanded-row", { lightTheme: true });
    await main
      .getByRole("button", { name: "Details: Closed issue summary" })
      .click();
    await expect(details).toHaveCount(0);
    const eventDetails = main.getByRole("region", {
      name: "Closed issue summary: details",
    });
    await expect(eventDetails).toBeVisible();
    await expect(eventDetails).toContainText("filters: labels includes bug");
    expect(
      (await eventDetails.textContent())?.split("labels includes bug"),
    ).toHaveLength(2);
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(details).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(details).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    const versionsRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
        "/api/automations/scheduled-1/versions",
    );
    await rows.first().hover();
    await expect
      .poll(() => [...summaryReads].sort())
      .toEqual([
        "/api/automations/scheduled-1",
        "/api/automations/scheduled-1/executions",
      ]);
    await rows.first().click();
    await expect(
      page.getByRole("heading", { name: "Weekly project summary" }),
    ).toBeVisible();
    expect(summaryReads).toHaveLength(2);
    await versionsRead;
    await page
      .getByRole("region", { name: "Recent runs" })
      .getByRole("img")
      .getByRole("link")
      .last()
      .hover();
    await expect(page.getByRole("tooltip")).toContainText("Duration");
  });

  test("To do lists an alert that the Inbox has not loaded yet", async ({
    page,
    dashboard,
  }) => {
    const report = structuredClone(automationReport);
    Object.assign(
      report.automations.find((automation) => automation.id === "scheduled-1")!,
      { lastRunStatus: "failed" },
    );
    await page.route(/\/api\/automations(?:\?.*)?$/, (route) =>
      route.fulfill({
        json: mockAutomationCollection(
          report,
          new URL(route.request().url()).searchParams,
        ),
      }),
    );
    const asks = Array.from({ length: 12 }, (_, index) => ({
      ...license,
      createdAt: new Date(Date.parse(NOW) - index * 60_000).toISOString(),
      id: `item-ask-${index}`,
      title: `Approve rollout step ${index}`,
    }));
    await mockInboxItems(page, {
      open: [...asks, automationAlert("scheduled-1", "Weekly project summary")],
      pageSize: 10,
    });
    await page.goto(`${dashboard.baseURL}/automations`);
    await expect(
      page.getByRole("region", { exact: true, name: "To do" }),
    ).toContainText("Weekly project summary");
  });
});
