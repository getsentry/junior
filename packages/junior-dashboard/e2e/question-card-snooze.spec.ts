import type { Page } from "@playwright/test";
import { openAsk } from "./askSheet";
import { desktop, mobile, screenshot } from "./screenshot";
import { expect, test } from "./test";
import { waitForOutlineRead } from "./harness";

// Three open questions. "Handle the negative invoices" is also for a
// teammate; the other two are for the viewer alone.
const THREE_QUESTIONS_ID = "internal:questions-qa";

async function openConversation(page: Page, baseURL: string) {
  await page.goto(
    `${baseURL}/conversations/${encodeURIComponent(THREE_QUESTIONS_ID)}`,
  );
}

/**
 * Reload the Conversation, and wait for the outline that each visit reads.
 */
async function reloadConversation(page: Page) {
  const outlineRead = waitForOutlineRead(page, THREE_QUESTIONS_ID);
  await page.reload();
  await outlineRead;
}

/**
 * Record the body of each request to a path that the page sends, once the
 * server answers it.
 */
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
    await openConversation(page, dashboard.baseURL);
    // A phone shows each card as one line, so the short transcript fits on
    // the screen there and needs no pill.
    if (!phone) {
      await expect(
        page.getByRole("button", { name: "3 questions waiting" }),
      ).toBeVisible();
    }

    // A question with two fields keeps its actions on one row, with the
    // progress under them. A phone opens the question in a sheet.
    const batch = await openAsk(
      card(page, "Choose the first migration batch"),
      phone,
    );
    await batch.getByRole("button", { name: "Send" }).scrollIntoViewIfNeeded();
    await expect(batch).toContainText("0 of 2 answered");
    // The card reads the question, not the viewer's snooze of its Inbox
    // item, so only the Inbox snoozes it.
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
  await openConversation(page, dashboard.baseURL);
  const shared = card(page, "Handle the negative invoices");
  await shared.scrollIntoViewIfNeeded();
  await shared.getByRole("button", { name: "Dismiss" }).click();
  await expect(shared).toContainText("Closed");
  await expect(
    shared.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(0);
  await reloadConversation(page);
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
    // The link leaves the URL, so a reload does not open the dialog again.
    // The item leaves once the list shows its row.
    await expect
      .poll(() => {
        const params = new URL(page.url()).searchParams;
        return [params.get("item"), params.get("snooze")];
      })
      .toEqual([null, null]);
    // A phone opens no sheet for the row, so the dialog stays in front.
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
