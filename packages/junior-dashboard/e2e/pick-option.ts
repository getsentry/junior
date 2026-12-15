import { expect, type Locator } from "@playwright/test";

export async function pickOption(option: Locator): Promise<void> {
  await option.click();
  await expect(option).toBeHidden();
}
