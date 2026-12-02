import type { Page } from "@playwright/test";
import type { ConversationChildAgent } from "@sentry/junior/api/schema";

import { NOW_MS } from "../src/mock-reporting/fixtures";
import { conversationMenuRow } from "./conversationMenu";
import { desktop, mobile, screenshot } from "./screenshot";
import { expect, test } from "./test";

const BILLING_ID = "6f1c2a7e-3b4d-4e5f-8a6b-7c8d9e0f1a21";
const BILLING = `/spaces/${BILLING_ID}`;

/**
 * Answer the Billing migration Lead's Threads with one or more in each
 * group. Row `index` moved last `index` hours before now. The mock Lead is
 * the only `local:web:` Conversation that the page reads Threads for.
 */
async function seedThreads(page: Page) {
  await page.route(
    (url) =>
      url.pathname.startsWith("/api/conversations/local%3Aweb%3A") &&
      url.pathname.endsWith("/agents"),
    (route) => {
      const conversationId = decodeURIComponent(
        new URL(route.request().url()).pathname.split("/")[3]!,
      );
      const row = (
        index: number,
        title: string,
        fields: Partial<ConversationChildAgent>,
      ): ConversationChildAgent => ({
        archivedAt: null,
        conversationId: `internal:space-thread-${index}`,
        cumulativeDurationMs: (index + 1) * 60_000,
        kind: "thread",
        lastResult: "done",
        status: "idle",
        title,
        treeState: "done",
        updatedAt: new Date(NOW_MS - index * 3_600_000).toISOString(),
        watching: false,
        ...fields,
      });
      return route.fulfill({
        json: {
          agents: [
            row(0, "Close out the dry run", {}),
            // A Thread that the mock API can open. A mock Inbox question
            // asks the viewer in it.
            row(1, "Check refund webhooks", {
              conversationId: "internal:questions-qa",
              status: "working",
              treeState: "working",
            }),
            row(2, "Backfill invoice IDs", { watching: true }),
            row(3, "Approve the cutover window", {}),
            row(4, "Reconcile Stripe balances", {
              lastResult: "failed",
              status: "failed",
            }),
            row(5, "Migrate tax settings", {
              status: "working",
              treeState: "working",
            }),
            row(6, "Map plan IDs", {}),
          ],
          conversationId,
        },
      });
    },
  );
}

test("a Space's Threads list in Agents by state, finished ones last", async ({
  dashboard,
  page,
}) => {
  await page.clock.setFixedTime(NOW_MS);
  await seedThreads(page);
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}${BILLING}`);
  const details = page.getByRole("complementary", {
    name: "Conversation details",
  });
  const work = details.getByRole("region", { exact: true, name: "Agents" });

  // An open ask and a failure first, then running, then waiting. Each
  // state keeps the loaded order, newest first. Details show the first
  // three, and the full list shows the rest and finished Threads.
  await expect(work.getByRole("link")).toHaveText([
    /Check refund webhooks/,
    /Reconcile Stripe balances/,
    /Migrate tax settings/,
  ]);
  await screenshot(page, "space-threads", {
    lightTheme: true,
    view: "desktop",
  });
  await work.getByRole("button", { name: /^All \d+$/ }).click();
  await expect(
    details
      .getByRole("region", { exact: true, name: "Waiting" })
      .getByRole("link"),
  ).toHaveText([/Backfill invoice IDs/]);
  await expect(
    details
      .getByRole("region", { exact: true, name: "Finished" })
      .getByRole("link"),
  ).toHaveText([
    /Close out the dry run/,
    /Approve the cutover window/,
    /Map plan IDs/,
  ]);

  // One click opens a Thread.
  await details.getByRole("link", { name: /Check refund webhooks/ }).click();
  await expect(page).toHaveURL(/\/conversations\/internal%3Aquestions-qa$/);
  await expect(
    page.getByRole("heading", { name: "Plan the billing migration" }),
  ).toBeVisible();
});

test("a phone shows a Space's Threads in its details sheet", async ({
  dashboard,
  page,
}) => {
  await page.clock.setFixedTime(NOW_MS);
  await seedThreads(page);
  await page.setViewportSize(mobile);
  await page.goto(`${dashboard.baseURL}${BILLING}`);
  await page.getByRole("button", { name: "Conversation menu" }).click();
  await conversationMenuRow(page, "Conversation details").click();
  const work = page
    .getByRole("dialog", { name: "Conversation details" })
    .getByRole("region", { exact: true, name: "Agents" });
  await expect(work.getByRole("link").first()).toHaveText(
    /Check refund webhooks/,
  );
  await screenshot(page, "space-threads", { lightTheme: true, view: "mobile" });
});
