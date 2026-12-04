import { describe, expect, it } from "vitest";
import { snoozeInboxItems } from "@/chat/inbox-snoozes/store";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import {
  seedMcpConversation,
  seedMcpInboxItem,
} from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

const CONVERSATION_ID = "slack:C123:1700000000.000500";

async function seedRelease() {
  await seedMcpConversation(testApp(), {
    conversationId: CONVERSATION_ID,
    email: MCP_TEST_VIEWER,
    title: "Release review",
  });
}

describe("searchInboxItems MCP tool", () => {
  it("returns only the open Inbox items that the viewer can see", async () => {
    await seedRelease();
    const mine = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the release",
    });
    await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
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
          conversationIds: [CONVERSATION_ID],
          needsViewer: true,
          question: "Ship it?",
          status: "open",
          title: "Approve the release",
          url: expect.any(String),
        }),
      ],
    });
  });

  it("filters by text", async () => {
    await seedRelease();
    for (const title of ["Approve the release", "Approve the budget"]) {
      await seedMcpInboxItem(testApp(), {
        conversationId: CONVERSATION_ID,
        email: MCP_TEST_VIEWER,
        title,
      });
    }
    const call = await connectMcpTools();

    const matched = await call("searchInboxItems", { q: "budget" });

    expect(matched.structuredContent).toEqual({
      items: [expect.objectContaining({ title: "Approve the budget" })],
    });
  });

  it("pages waiting-first with no gaps or repeats", async () => {
    await seedRelease();
    const waiting = [];
    for (const title of ["Approve A", "Approve B"]) {
      waiting.push(
        await seedMcpInboxItem(testApp(), {
          conversationId: CONVERSATION_ID,
          email: MCP_TEST_VIEWER,
          title,
        }),
      );
    }
    // The newest item, but it needs no one, so it comes last.
    const notice = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      kind: "notice",
      title: "Release review replied",
    });
    const call = await connectMcpTools();

    const first = await call("searchInboxItems", { limit: 2 });
    const firstPage = first.structuredContent as {
      items: { id: string }[];
      nextCursor?: string;
    };
    const second = await call("searchInboxItems", {
      cursor: firstPage.nextCursor,
      limit: 2,
    });

    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(new Set(firstPage.items.map((item) => item.id))).toEqual(
      new Set(waiting.map((item) => item.id)),
    );
    expect(second.structuredContent).toEqual({
      items: [expect.objectContaining({ id: notice.id })],
    });
  });

  it("returns only the items that wait on the viewer", async () => {
    await seedRelease();
    const waiting = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the release",
    });
    const notice = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      kind: "notice",
      title: "Release review replied",
    });
    const forEveryoneOnly = await seedMcpInboxItem(testApp(), {
      assignedToEveryone: true,
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      namesViewer: false,
      title: "Approve the canary",
    });
    const snoozed = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the hotfix",
    });
    await snoozeInboxItems(testApp().sql.db(), {
      items: [{ inboxItemId: snoozed.id, triggers: [] }],
      nowMs: Date.now(),
      userId: snoozed.assignees[0]!.userId,
    });
    const othersItem = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Approve the budget",
    });
    const call = await connectMcpTools();

    // A Conversation's list shows every item linked to it.
    const all = await call("searchInboxItems", {
      conversationId: CONVERSATION_ID,
    });
    const needed = await call("searchInboxItems", {
      conversationId: CONVERSATION_ID,
      needsViewer: true,
    });

    expect(
      new Set(
        (all.structuredContent as { items: { id: string }[] }).items.map(
          (item) => item.id,
        ),
      ),
    ).toEqual(
      new Set(
        [waiting, notice, forEveryoneOnly, snoozed, othersItem].map(
          (item) => item.id,
        ),
      ),
    );
    expect(needed.structuredContent).toEqual({
      items: [expect.objectContaining({ id: waiting.id, needsViewer: true })],
    });
  });

  it("refuses a cursor from another search", async () => {
    await seedRelease();
    for (const title of ["Approve the release", "Approve the budget"]) {
      await seedMcpInboxItem(testApp(), {
        conversationId: CONVERSATION_ID,
        email: MCP_TEST_VIEWER,
        title,
      });
    }
    const call = await connectMcpTools();
    const first = await call("searchInboxItems", { limit: 1 });
    const { nextCursor } = first.structuredContent as { nextCursor: string };

    const result = await call("searchInboxItems", {
      cursor: nextCursor,
      limit: 1,
      needsViewer: true,
    });

    expect(result).toMatchObject({
      content: [
        {
          text: "The cursor is not from this search. Omit `cursor` to read the first page.",
        },
      ],
      isError: true,
    });
  });
});
