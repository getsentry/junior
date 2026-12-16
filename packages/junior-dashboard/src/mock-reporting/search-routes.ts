import type { Hono } from "hono";
import { jsonResponse, type JuniorApiVariables } from "@sentry/junior/api";
import { searchReportSchema } from "@sentry/junior/api/schema";
import { errorResponse } from "./errors";
import { NOW_MS, readMockAutomationList } from "./fixtures";
import { readMockInboxItems } from "./inbox-items";
import { mockSearchReport } from "./search";
import { readMockSearchTodos } from "./todos";

export function readMockSearchRows() {
  return {
    automations: readMockAutomationList().automations,
    inboxItems: [
      ...readMockInboxItems(NOW_MS, {}),
      ...readMockInboxItems(NOW_MS, { closed: true }),
    ],
    memories: [],
    todos: readMockSearchTodos(),
  };
}

export function registerMockSearchRoutes(
  app: Hono<{ Variables: JuniorApiVariables }>,
): void {
  app.get("/search", (c) => {
    const report = mockSearchReport(
      readMockSearchRows(),
      new URL(c.req.url).searchParams,
    );
    return report
      ? jsonResponse(searchReportSchema, report)
      : errorResponse("Invalid search query.", 400);
  });
}
