import type { Page } from "@playwright/test";
import { findMockThreadDetail, mockFeedPage } from "../mock-reports";

export function threadMenuRow(page: Page, name: string | RegExp) {
  return page
    .getByRole("menuitem", { name, exact: true })
    .or(page.getByRole("dialog").getByRole("button", { name, exact: true }));
}

export async function chooseTranscriptView(
  page: Page,
  view: "Thread" | "Event log",
) {
  await page.getByRole("button", { name: "Thread menu" }).click();
  const name = view === "Event log" ? "Open event log" : "Back to thread";
  await threadMenuRow(page, name).click();
}

export async function viewAsParticipant(page: Page) {
  await page.route(
    (url) => /^\/api\/threads(?:\/[^/]+)?$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const url = new URL(route.request().url());
      if (url.pathname === "/api/threads") {
        const feed = await mockFeedPage(route);
        return route.fulfill({
          json: {
            ...feed,
            threads: feed.threads.map((conversation) => ({
              ...conversation,
              isParticipant: true,
            })),
          },
        });
      }
      const detail = await findMockThreadDetail(route);
      if (!detail) return route.fallback();
      await route.fulfill({ json: { ...detail, isParticipant: true } });
    },
  );
}
