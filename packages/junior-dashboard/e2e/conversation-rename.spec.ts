import type { Page, Request } from "@playwright/test";

import { threadMenuRow, viewAsParticipant } from "./conversationMenu";
import { mobile, screenshot } from "./screenshot";
import { expect, test } from "./test";

const CONVERSATION_PATH = `/conversations/${encodeURIComponent(
  "slack:CQA123:1770003600.000200",
)}`;
const TITLE = "Investigate checkout latency";

function isThreadUpdate(request: Request): boolean {
  return (
    request.method() === "PATCH" &&
    /^\/api\/threads\/[^/]+$/.test(new URL(request.url()).pathname)
  );
}

function recordRenames(page: Page): unknown[] {
  const bodies: unknown[] = [];
  page.on("request", (request) => {
    if (isThreadUpdate(request)) {
      bodies.push(request.postDataJSON());
    }
  });
  return bodies;
}

async function openRename(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Thread menu" }).click();
  await threadMenuRow(page, "Rename").click();
}

test("renames a conversation from the menu", async ({ page, dashboard }) => {
  await viewAsParticipant(page);
  const renames = recordRenames(page);
  await page.goto(`${dashboard.baseURL}${CONVERSATION_PATH}`);
  const title = page.getByRole("heading", { name: TITLE });
  const field = page.getByRole("textbox", { name: "Thread title" });
  await expect(title).toBeVisible();
  await expect(title.getByRole("button")).toHaveCount(0);
  await screenshot(page, "conversation-title", { lightTheme: true });

  await openRename(page);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(TITLE);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await field.fill("Checkout latency notes");
  await screenshot(page, "conversation-title-editing", {
    lightTheme: true,
    view: "desktop",
  });
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(title).toBeVisible();

  await openRename(page);
  await field.fill("   ");
  await field.press("Enter");
  await expect(title).toBeVisible();

  const saved = page.waitForResponse((response) =>
    isThreadUpdate(response.request()),
  );
  await openRename(page);
  await page.keyboard.type("  Checkout latency follow-up ");
  await page.keyboard.press("Enter");
  expect((await saved).ok()).toBe(true);
  await expect(
    page.getByRole("heading", { name: "Checkout latency follow-up" }),
  ).toBeVisible();
  expect(renames).toEqual([{ title: "Checkout latency follow-up" }]);
});

test("a failed rename on a phone keeps the old title", async ({
  page,
  dashboard,
}) => {
  await viewAsParticipant(page);
  await page.route(
    (url) => /^\/api\/threads\/[^/]+$/.test(url.pathname),
    (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ json: { error: "unavailable" }, status: 503 })
        : route.fallback(),
  );
  await page.setViewportSize(mobile);
  await page.goto(`${dashboard.baseURL}${CONVERSATION_PATH}`);

  await openRename(page);
  const field = page.getByRole("textbox", { name: "Thread title" });
  await expect(field).toBeFocused();
  await field.fill("Checkout latency follow-up");
  await screenshot(page, "conversation-title-editing", {
    lightTheme: true,
    view: "mobile",
  });
  await field.press("Enter");

  await expect(page.getByText("Could not rename.")).toBeVisible();
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  await screenshot(page, "conversation-title-error", { lightTheme: true });
});
