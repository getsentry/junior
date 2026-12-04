import { expect, test } from "../test";
import { screenshot } from "../screenshot";

test.describe("new UI", () => {
  test("explores people activity", async ({ page, dashboard }) => {
    await page.setViewportSize({ height: 900, width: 1600 });
    await page.goto(`${dashboard.baseURL}/system/people`);

    await expect(
      page.getByRole("heading", { name: "People", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: "Active people per 6 hours" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "7d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByRole("combobox", { name: "Sort people" }),
    ).toHaveValue("spend");
    await expect(page.getByText("Model spend", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Highest spend", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Biggest increase", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { exact: true, name: "System" })
        .getByRole("link", { name: "People" }),
    ).toHaveAttribute("aria-current", "page");
    await screenshot(page, "people");
    await page.getByRole("button", { name: "24h" }).click();
    await expect(page.getByRole("button", { name: "24h" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByRole("img", { name: "Active people per hour" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "90d" }).click();
    await expect(page.getByRole("button", { name: "90d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByRole("img", { name: "Active people per day" }),
    ).toBeVisible();
  });

  test("opens a person profile", async ({ page, dashboard }) => {
    await page.goto(
      `${dashboard.baseURL}/people/${encodeURIComponent("avery@sentry.io")}`,
    );

    await expect(
      page.getByRole("heading", { name: "Avery Chen", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Code", exact: true }),
    ).toBeVisible();
    await screenshot(page, "person-profile");
  });

  test("a profile's window is in its URL", async ({ page, dashboard }) => {
    const profile = `${dashboard.baseURL}/people/${encodeURIComponent("avery@sentry.io")}`;
    await page.goto(`${profile}?range=7d#usage`);
    const week = page.getByRole("button", { name: "7d", exact: true });
    await expect(week).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "90d", exact: true }).click();
    await expect(page).toHaveURL(/[?&]range=90d(?:&|#|$)/);
    // The default window, 30d, keeps the URL short.
    await page.getByRole("button", { name: "30d", exact: true }).click();
    await expect(page).not.toHaveURL(/range=/);
  });
});
