import type { Page } from "@playwright/test";

import { expect, test } from "./test";

const THREAD_ID = "slack:CQA123:1770000000.000100";

async function openComposer(page: Page, baseURL: string) {
  await page.goto(`${baseURL}/conversations/${encodeURIComponent(THREAD_ID)}`);
  const composer = page.getByRole("textbox", {
    name: "Continue this thread",
  });
  await expect(composer).toHaveAttribute("contenteditable", "true");
  await composer.click();
  return composer;
}

async function recordSent(page: Page): Promise<string[]> {
  const sent: string[] = [];
  await page.route("**/api/threads/*/messages", async (route) => {
    if (route.request().method() === "POST") {
      sent.push(route.request().postDataJSON().message);
    }
    await route.fallback();
  });
  return sent;
}

test("Markdown markers show only while the caret is at their span", async ({
  page,
  dashboard,
}) => {
  const sent = await recordSent(page);
  const composer = await openComposer(page, dashboard.baseURL);
  await composer.pressSequentially("Ship **this** now");
  const markers = composer.getByText("**", { exact: true });
  const bold = composer.getByRole("strong").filter({ hasText: /^this$/ });
  await expect(bold).toHaveCount(1);
  await expect(markers).toHaveCount(2);
  await expect(markers.first()).toBeHidden();

  for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowLeft");
  await expect(markers.first()).toBeVisible();
  await expect(markers.last()).toBeVisible();
  await expect(bold).toHaveCount(1);

  await page.keyboard.press("Home");
  await expect(markers.first()).toBeHidden();

  await page.keyboard.press("Enter");
  await expect.poll(() => sent).toEqual(["Ship **this** now"]);
});

test("arrow keys and a click reach a span's edge, then move one character", async ({
  page,
  dashboard,
}) => {
  const composer = await openComposer(page, dashboard.baseURL);
  await composer.pressSequentially("a **b** c");

  await page.keyboard.press("Home");
  for (let step = 0; step < 7; step++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("X");
  await expect(composer).toHaveText("a **b**X c");

  await page.keyboard.press("End");
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("Y");
  await expect(composer).toHaveText("a **b**YX c");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(composer).toHaveText("a **b**X c");

  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await composer.pressSequentially("go **abc** now");
  await page.keyboard.press("Home");
  const bold = composer.getByRole("strong").filter({ hasText: /^abc$/ });
  await bold.click({ position: { x: 1, y: 5 } });
  await page.keyboard.type("x");
  await expect(composer).toHaveText("go **xabc** now");
});

test("Enter continues a list or leaves a rule, and sends only after the block ends", async ({
  page,
  dashboard,
}) => {
  const sent = await recordSent(page);
  const composer = await openComposer(page, dashboard.baseURL);
  await composer.pressSequentially("1. Item one");
  await page.keyboard.press("Enter");
  await composer.pressSequentially("Item two");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await composer.pressSequentially("Thanks");
  expect(sent).toEqual([]);
  await page.keyboard.press("Enter");
  await expect.poll(() => sent).toEqual(["1. Item one\n2. Item two\nThanks"]);

  await expect(composer).toHaveText("");
  await composer.pressSequentially("- one");
  await page.keyboard.press("Shift+Enter");
  await composer.pressSequentially("two");
  for (let step = 0; step < 3; step++) await page.keyboard.press("Enter");
  await expect.poll(() => sent.at(-1)).toBe("- one\n- two");

  await expect(composer).toHaveText("");
  await composer.pressSequentially("---");
  const rule = composer.getByText("---", { exact: true });
  await expect(rule).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(rule).toHaveAttribute("data-hidden");
  await page.keyboard.press("Backspace");
  await expect(rule).not.toHaveAttribute("data-hidden");
  await page.keyboard.press("Enter");
  await composer.pressSequentially("logs");
  expect(sent).toHaveLength(2);
  await page.keyboard.press("Enter");
  await expect.poll(() => sent.at(-1)).toBe("---\nlogs");
});

test("turning off the live Markdown preview gives a plain composer", async ({
  page,
  dashboard,
}) => {
  const sent = await recordSent(page);
  await page.goto(`${dashboard.baseURL}/settings`);
  const setting = page.getByRole("checkbox", {
    name: "Live Markdown preview",
  });
  await expect(setting).toBeChecked();
  await setting.click();
  await expect(setting).not.toBeChecked();

  const composer = await openComposer(page, dashboard.baseURL);
  await composer.pressSequentially("**Ship** it");
  await expect(composer.getByRole("strong")).toHaveCount(0);
  await page.keyboard.press("Shift+Enter");
  await composer.pressSequentially("1. Item one");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent).toEqual(["**Ship** it\n1. Item one"]);
});
