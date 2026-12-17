import type { Locator } from "@playwright/test";
import { openAsk } from "./askSheet";
import { digest, mockInboxItems } from "./inbox/inbox-fixture";
import { distanceFromBottom } from "./long-transcript-fixture";
import { desktop, mobile, screenshot } from "./screenshot";
import { expect, test } from "./test";

const QUESTION_THREAD_ID = "internal:question-qa";

async function expectRelated(question: Locator, items: boolean) {
  const related = question.getByRole("region", { name: "Related" });
  await expect(question.getByRole("region", { name: "Links" })).toHaveCount(0);
  await expect(
    related.getByRole("link", { name: "Canary error rate" }),
  ).toHaveAttribute("href", /release=payments-v42/);
  await expect(related).toContainText("Flat for 30 minutes.");
  await expect(
    related.getByRole("link", { name: "Hold the payments-v42 deploy" }),
  ).toHaveCount(items ? 1 : 0);
  await expect(
    related.getByRole("link", { name: "Checkout latency triage" }),
  ).toHaveCount(1);
  await expect(related).toContainText("Where p95 is tracked.");
  return related;
}

for (const view of [desktop, mobile]) {
  test(`shows a question's related links above its choices (${view.name})`, async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize(view);
    await page.goto(
      `${dashboard.baseURL}/conversations/${encodeURIComponent(QUESTION_THREAD_ID)}`,
    );
    const question = page.getByRole("region", {
      name: "Asked Approve the payments-v42 rollout",
    });
    await expect(
      page.getByRole("region", { name: "Asked Pick the canary region" }),
    ).toBeVisible();
    await expect
      .poll(() => distanceFromBottom(page.getByLabel("Thread transcript")))
      .toBeLessThanOrEqual(1);
    await expectRelated(await openAsk(question, view === mobile), false);
    if (view === desktop) {
      await question.scrollIntoViewIfNeeded();
      await expect(
        page.getByRole("button", { name: /questions? waiting$/ }),
      ).toHaveCount(0);
    }
    await screenshot(page, "inbox-item-related-card", {
      lightTheme: true,
      view: view.name,
    });
  });
}

test("an Inbox question row shows its related links and items", async ({
  dashboard,
  page,
}) => {
  await page.setViewportSize(desktop);
  await page.goto(`${dashboard.baseURL}/inbox?view=inbox&item=qa-rollout`);
  const related = await expectRelated(
    page.getByRole("region", { name: "Approve the payments-v42 rollout" }),
    true,
  );
  await related.getByRole("button", { name: "Show 1 more" }).click();
  const link = related.getByRole("link", {
    name: "Checkout p95 rose after payments-v42",
  });
  await expect(link).toHaveAttribute("href", /item=qa-p95-rose/);
  await link.click();
  await expect(
    page.getByRole("region", { name: "Checkout p95 rose after payments-v42" }),
  ).toBeVisible();
});

test("a related link to an object opens its hover card", async ({
  dashboard,
  page,
}) => {
  const notice = {
    ...digest,
    request: {
      related: [
        {
          label: "Sidebar tabs",
          url: "https://github.com/getsentry/junior/pull/3052",
        },
      ],
    },
  };
  await page.setViewportSize(desktop);
  await mockInboxItems(page, { open: [notice] });
  await page.goto(`${dashboard.baseURL}/inbox?item=${notice.id}`);
  await page
    .getByRole("region", { name: "Related" })
    .getByRole("link", { name: "Sidebar tabs" })
    .hover();
  await expect(
    page.getByRole("region", {
      name: "Pull request: feat(dashboard): Tabs in the dashboard sidebar",
    }),
  ).toBeVisible();
});
