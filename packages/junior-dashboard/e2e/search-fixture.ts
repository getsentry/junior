import type { Page } from "@playwright/test";
import type {
  AutomationListItem,
  SearchInboxItem,
  SearchMemory,
} from "@sentry/junior/api/schema";

import { mockSearchReport } from "../src/mock-reporting/search";
import { mockServerSearchRows } from "./mock-reports";

type SearchRows = {
  automations?: () => readonly AutomationListItem[];
  inboxItems?: () => readonly (SearchInboxItem & { body: string })[];
  memories?: () => readonly SearchMemory[];
};

const pageRows = new WeakMap<Page, SearchRows>();

export async function mockSearchRows(
  page: Page,
  rows: SearchRows,
): Promise<void> {
  const known = pageRows.get(page);
  if (known) {
    Object.assign(known, rows);
    return;
  }
  const mocked = { ...rows };
  pageRows.set(page, mocked);
  await page.route(/\/api\/search\?/, async (route) => {
    const served = await mockServerSearchRows();
    const report = mockSearchReport(
      {
        automations: mocked.automations?.() ?? served.automations,
        inboxItems: mocked.inboxItems?.() ?? served.inboxItems,
        memories: mocked.memories?.() ?? served.memories,
        todos: served.todos,
      },
      new URL(route.request().url()).searchParams,
    );
    return report
      ? route.fulfill({ json: report })
      : route.fulfill({
          json: { error: "Invalid search query." },
          status: 400,
        });
  });
}
