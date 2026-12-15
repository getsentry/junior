import type { Page } from "@playwright/test";
import { openAsk } from "./askSheet";
import { desktop, mobile, screenshot } from "./screenshot";
import { expect, test } from "./test";
import { waitForOutlineRead } from "./harness";

const THREE_QUESTIONS_ID = "internal:questions-qa";

async function openThread(page: Page, baseURL: string) {
  await page.goto(
    `${baseURL}/conversations/${encodeURIComponent(THREE_QUESTIONS_ID)}`,
  );
}

async function reloadThread(page: Page) {
  const outlineRead = waitForOutlineRead(page, THREE_QUESTIONS_ID);
  await page.reload();
  await outlineRead;
}

function recordBodies(page: Page, path: string) {
  const bodies: unknown[] = [];
  page.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname.endsWith(path)) {
      bodies.push(request.postDataJSON());
    }
  });
  return bodies;
}

const card = (page: Page, title: string) =>
  page.getByRole("region", { name: `Asked ${title}` });

for (const view of [desktop, mobile]) {
  test(`a question card in the transcript has no Snooze (${view.name})`, async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize(view);
    const phone = view === mobile;
    await openThread(page, dashboard.baseURL);
    if (!phone) {
      await expect(
        page.getByRole("button", { name: "3 questions waiting" }),
      ).toBeVisible();
    }

    const batch = await openAsk(
      card(page, "Choose the first migration batch"),
      phone,
    );
    await batch.getByRole("button", { name: "Send" }).scrollIntoViewIfNeeded();
    await expect(batch).toContainText("0 of 2 answered");
    await expect(
      batch.getByRole("button", { name: /^(Dismiss|Snooze|Send)$/ }),
    ).toHaveText(["Dismiss", "Send"]);
    await screenshot(page, "conversation-question-card-actions", {
      lightTheme: true,
      view: view.name,
    });
    if (phone) {
      await batch.getByRole("button", { exact: true, name: "Close" }).click();
      await expect(batch).toHaveCount(0);
    }
  });
}

test("Dismiss closes a shared question for everyone", async ({
  dashboard,
  page,
}) => {
  await page.setViewportSize(desktop);
  await openThread(page, dashboard.baseURL);
  const shared = card(page, "Handle the negative invoices");
  await shared.scrollIntoViewIfNeeded();
  await shared.getByRole("button", { name: "Dismiss" }).click();
  await expect(shared).toContainText("Closed");
  await expect(
    shared.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(0);
  await reloadThread(page);
  await expect(
    page.getByRole("button", { name: "2 questions waiting" }),
  ).toBeVisible();
});

for (const view of [desktop, mobile]) {
  test(`a Slack card's Snooze link opens the item's snooze dialog (${view.name})`, async ({
    dashboard,
    page,
  }) => {
    await page.setViewportSize(view);
    const snoozes = recordBodies(page, "/api/inbox/snoozes");
    await page.goto(
      `${dashboard.baseURL}/inbox?item=qa-migration-negative&snooze=1`,
    );
    const dialog = page.getByRole("dialog", { name: "Custom snooze" });
    await expect(dialog).toBeVisible();
    await expect
      .poll(() => {
        const params = new URL(page.url()).searchParams;
        return [params.get("item"), params.get("snooze")];
      })
      .toEqual([null, null]);
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await screenshot(page, "inbox-linked-snooze-dialog", {
      lightTheme: true,
      view: view.name,
    });
    await dialog.getByRole("button", { name: "Someday" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => snoozes)
      .toEqual([
        expect.objectContaining({
          inboxItemId: "qa-migration-negative",
          untilClosed: true,
        }),
      ]);
  });
}

test("an Inbox question card reads Dismiss, Snooze, then Send", async ({
  dashboard,
  page,
}) => {
  await page.setViewportSize(desktop);
  await page.goto(
    `${dashboard.baseURL}/inbox?view=inbox&item=qa-migration-negative`,
  );
  const inboxCard = page.locator('[data-inbox-card="qa-migration-negative"]');
  await expect(inboxCard).toContainText(
    "What should happen to the 12 negative invoices?",
  );
  await expect(
    inboxCard.getByRole("button", { name: /^(Dismiss|Snooze|Send)$/ }),
  ).toHaveText(["Dismiss", "Snooze", "Send"]);
});
