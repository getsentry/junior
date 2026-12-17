import type { Page } from "@playwright/test";

import { NOW_MS } from "../../src/mock-reporting/fixtures";
import {
  expandRow,
  license,
  mockInboxItems,
  rollout,
  rowHead,
} from "./inbox-fixture";
import { expect, test } from "../test";

test.describe("snooze times", () => {
  test.use({ locale: "en-US", timezoneId: "America/New_York" });

  const checkout = "Investigate checkout latency";
  const todo = (page: Page) => page.getByRole("region", { name: "To do" });
  const menu = (page: Page) =>
    page.getByRole("dialog", { name: "Snooze until" });
  const custom = (page: Page) =>
    page.getByRole("dialog", { name: "Custom snooze" });

  const openMenu = (page: Page) =>
    todo(page)
      .locator("li[data-expanded]")
      .getByRole("button", { name: "Snooze" })
      .click();

  const wakes = (page: Page) =>
    expect
      .poll(async () => {
        await page.clock.fastForward(5_000);
        return rowHead(todo(page), checkout).count();
      })
      .toBe(1);

  test.beforeEach(async ({ dashboard, page }) => {
    await page.clock.install({ time: NOW_MS });
    await mockInboxItems(page, {
      now: () => page.evaluate(() => Date.now()),
      open: [license, rollout],
    });
    const polled = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/api/versions"),
    );
    await page.goto(`${dashboard.baseURL}/inbox`);
    await polled;
    await expandRow(rowHead(todo(page), checkout));
    await openMenu(page);
  });

  test("the menu shows each choice with its time, and number keys pick them", async ({
    page,
  }) => {
    await expect(menu(page).getByRole("button")).toHaveText([
      /^15m\s*08:15$/,
      /^30m\s*08:30$/,
      /^1h\s*09:00$/,
      /^3h\s*11:00$/,
      /^This afternoon\s*14:00$/,
      /^This evening\s*18:00$/,
      /^Tomorrow morning\s*Sat 09:00$/,
      /^Next week\s*Mon 09:00$/,
      "Someday",
      "Custom…",
    ]);
    await expect(menu(page).getByRole("button").first()).toHaveAccessibleName(
      "15 minutes 08:15",
    );
    await expect(
      menu(page).getByRole("button", { name: /^15 minutes/ }),
    ).toBeFocused();
    await page.keyboard.press("9");
    await expect(menu(page)).toHaveCount(0);
    await expect(
      custom(page).getByRole("button", {
        name: "Pick a pull request or issue",
      }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(custom(page)).toHaveCount(0);
    await expect(rowHead(todo(page), checkout)).toBeVisible();
  });

  test("a duration that wakes tomorrow shows only its time in the cell", async ({
    page,
  }) => {
    await page.keyboard.press("Escape");
    await page.clock.fastForward("15:00:00");
    await openMenu(page);
    const threeHours = menu(page).getByRole("button", { name: /^3 hours/ });
    await expect(threeHours).toHaveText(/^3h\s*02:00$/);
    await expect(threeHours).toHaveAccessibleName("3 hours Sat 02:00");
  });

  test("Custom rejects a past time", async ({ page }) => {
    await menu(page).getByRole("button", { name: "Custom…" }).click();
    const at = custom(page).getByLabel("Wake at");
    await at.fill("2026-08-07T07:30");
    await at.press("Enter");
    await expect(custom(page).getByRole("alert")).toHaveText(
      "Pick a time in the future.",
    );
    await expect(at).toHaveAttribute("aria-invalid", "true");
    await page.keyboard.press("Escape");
    await expect(rowHead(todo(page), checkout)).toBeVisible();
  });

  test("Custom snoozes the row until the picked time", async ({ page }) => {
    await menu(page).getByRole("button", { name: "Custom…" }).click();
    const at = custom(page).getByLabel("Wake at");
    await at.fill("2026-08-07T10:30");
    await at.press("Enter");
    await expect(rowHead(todo(page), checkout)).toHaveCount(0);
    await page.clock.fastForward("02:29:00");
    await expect(rowHead(todo(page), checkout)).toHaveCount(0);
    await page.clock.fastForward("00:01:01");
    await wakes(page);
  });
});
