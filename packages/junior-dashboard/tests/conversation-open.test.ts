import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";
import { createDashboardApp } from "../src/app";
import { DASHBOARD_QA_CONVERSATION_ID } from "../src/mock-reporting/fixtures";
import {
  auth,
  embeddedConversationDetail,
  resetDashboardEnv,
} from "./dashboard-test-helpers";

let appContext: AppContext;

beforeEach(() => {
  appContext = createTestAppContext();
});

afterEach(() => {
  resetDashboardEnv();
});

// Run the page's inline head script that starts the first detail read, and
// return that read.
function headScriptRead(html: string, pathname: string) {
  const window: Record<string, unknown> = {
    fetch: () => Promise.resolve(new Response()),
    localStorage: { getItem: () => null },
    location: { pathname },
  };
  const head = html.slice(0, html.indexOf("</head>"));
  for (const chunk of head.split("<script>").slice(1)) {
    const script = chunk.slice(0, chunk.indexOf("</script>"));
    if (!script.includes("__JUNIOR_DASHBOARD_EARLY_DETAIL__")) continue;
    runInNewContext(script, {
      document: { addEventListener: () => {}, querySelector: () => null },
      window,
    });
  }
  const early = window["__JUNIOR_DASHBOARD_EARLY_RESPONSE__"] as
    | { path: string }
    | undefined;
  return early?.path;
}

const qaId = encodeURIComponent(DASHBOARD_QA_CONVERSATION_ID);
const qaRead = `/api/conversations/${qaId}?unreadPage=true&mailbox=true`;

describe("conversationOpenScript", () => {
  it.each([
    ["/", `/conversations/${qaId}`, qaRead],
    ["/", `/conversations/${DASHBOARD_QA_CONVERSATION_ID}`, qaRead],
    ["/", "/conversations/new", undefined],
    ["/", `/conversations/${qaId}/events`, undefined],
    ["/", "/conversations", undefined],
    ["/ops", `/ops/conversations/${qaId}`, qaRead],
    ["/ops", "/ops/conversations/new", undefined],
    ["/ops", "/ops/conversations", undefined],
  ])(
    "starts the detail read that the server embeds (%s, %s)",
    async (basePath, pathname, read) => {
      // Mock reports answer the QA Conversation's detail with a 200.
      const app = createDashboardApp({
        app: appContext,
        agentName: "Junior",
        allowedDomains: ["sentry.io"],
        auth: auth({
          user: { email: "person@sentry.io", emailVerified: true },
        }),
        basePath,
        mockConversations: true,
      });

      const html = await (
        await app.fetch(new Request(`http://localhost${pathname}`))
      ).text();

      expect(embeddedConversationDetail(html)?.path).toBe(read);
      expect(headScriptRead(html, pathname)).toBe(read);
    },
  );
});
