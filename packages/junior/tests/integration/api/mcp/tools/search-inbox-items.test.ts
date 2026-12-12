import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import {
  seedMcpThread,
  seedMcpInboxItem,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000500";

async function seedRelease() {
  await seedMcpThread(testApp(), {
    conversationId: THREAD_ID,
    email: MCP_TEST_VIEWER,
    title: "Release review",
  });
}

describe("searchInboxItems MCP tool", () => {
  it("returns only the open Inbox items that the viewer can see", async () => {
    await seedRelease();
    const mine = await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the release",
    });
    await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Approve the budget",
    });
    const call = await connectMcpTools();

    const result = await call("searchInboxItems");

    expect(result.structuredContent).toEqual({
      items: [
        expect.objectContaining({
          id: mine.id,
          canAct: true,
          threadIds: [THREAD_ID],
          needsViewer: true,
          question: "Ship it?",
          status: "open",
          title: "Approve the release",
          url: expect.any(String),
        }),
      ],
    });
  });

  it("filters by text and pages past the limit", async () => {
    await seedRelease();
    for (const title of ["Approve the release", "Approve the budget"]) {
      await seedMcpInboxItem(testApp(), {
        conversationId: THREAD_ID,
        email: MCP_TEST_VIEWER,
        title,
      });
    }
    const call = await connectMcpTools();

    const matched = await call("searchInboxItems", { q: "budget" });
    const limited = await call("searchInboxItems", { limit: 1 });

    expect(matched.structuredContent).toEqual({
      items: [expect.objectContaining({ title: "Approve the budget" })],
    });
    expect(limited.structuredContent).toEqual({
      items: [expect.any(Object)],
      nextCursor: expect.any(String),
    });
    // A cursor of a Thread's list reads the next page of that list.
    const first = await call("searchInboxItems", {
      limit: 1,
      threadId: THREAD_ID,
    });
    const { nextCursor } = first.structuredContent as { nextCursor: string };
    const second = await call("searchInboxItems", {
      cursor: nextCursor,
      limit: 1,
      threadId: THREAD_ID,
    });
    expect(second.structuredContent).toEqual({
      items: [expect.any(Object)],
    });
  });
});
