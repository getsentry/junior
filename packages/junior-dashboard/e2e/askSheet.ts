import { expect, type Locator, type Page } from "@playwright/test";

export async function openAsk(record: Locator, phone: boolean) {
  if (!phone) return record;
  await record.click({ position: { x: 4, y: 4 } });
  const sheet = record.page().getByRole("dialog");
  await expect(sheet).toBeVisible();
  return sheet;
}

export async function expectQuestionsPillHidden(page: Page) {
  await expect(
    page.getByRole("button", {
      includeHidden: true,
      name: "1 question waiting",
    }),
  ).toBeHidden();
}
