import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Return where a transcript record's ask shows. A phone shows the record as
 * one line, and a tap opens the ask in a sheet.
 */
export async function openAsk(record: Locator, phone: boolean) {
  if (!phone) return record;
  // A tap on the record's corner, away from its title, opens it too.
  await record.click({ position: { x: 4, y: 4 } });
  const sheet = record.page().getByRole("dialog");
  await expect(sheet).toBeVisible();
  return sheet;
}

/**
 * Wait until the questions pill hides, as it does once the one waiting
 * question's card shows in full. A shot taken before then shows the pill.
 * A dialog or sheet makes the page behind it hidden to assistive tech, so
 * the pill is found there too.
 */
export async function expectQuestionsPillHidden(page: Page) {
  await expect(
    page.getByRole("button", {
      includeHidden: true,
      name: "1 question waiting",
    }),
  ).toBeHidden();
}
