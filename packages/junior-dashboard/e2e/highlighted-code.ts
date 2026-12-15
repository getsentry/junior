import { expect, type Locator } from "@playwright/test";

export async function waitForHighlightedCode(scope: Locator): Promise<void> {
  await expect(scope.locator("pre.shiki").first()).toBeVisible();
}
