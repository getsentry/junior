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

describe("getInboxItem MCP tool", () => {
  it("returns an Inbox item that the viewer can act on", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    const item = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the release",
    });
    const call = await connectMcpTools();

    const result = await call("getInboxItem", { id: item.id });

    expect(result.structuredContent).toEqual({
      item: expect.objectContaining({
        id: item.id,
        body: "Pick one.",
        canAct: true,
        kind: "action",
        needsViewer: true,
        question: "Ship it?",
        title: "Approve the release",
      }),
    });
  });

  it("marks only open actions that wait on the viewer now", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    const notice = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      kind: "notice",
      title: "Release review replied",
    });
    const forEveryoneAndViewer = await seedMcpInboxItem(testApp(), {
      assignedToEveryone: true,
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the rollout",
    });
    // The dashboard badge counts only items that name the viewer.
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
    const call = await connectMcpTools();

    const noticeResult = await call("getInboxItem", { id: notice.id });
    const everyoneAndViewerResult = await call("getInboxItem", {
      id: forEveryoneAndViewer.id,
    });
    const everyoneOnlyResult = await call("getInboxItem", {
      id: forEveryoneOnly.id,
    });
    const snoozedResult = await call("getInboxItem", { id: snoozed.id });

    expect(noticeResult.structuredContent).toEqual({
      item: expect.objectContaining({
        canAct: true,
        kind: "notice",
        needsViewer: false,
      }),
    });
    expect(everyoneAndViewerResult.structuredContent).toEqual({
      item: expect.objectContaining({
        assignees: [],
        needsViewer: true,
      }),
    });
    expect(everyoneOnlyResult.structuredContent).toEqual({
      item: expect.objectContaining({
        assignees: [],
        canAct: true,
        needsViewer: false,
      }),
    });
    expect(snoozedResult.structuredContent).toEqual({
      item: expect.objectContaining({ canAct: true, needsViewer: false }),
    });
  });

  it("refuses another person's private Inbox item", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Budget review",
      visibility: "private",
    });
    const item = await seedMcpInboxItem(testApp(), {
      conversationId: CONVERSATION_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Approve the budget",
    });
    const call = await connectMcpTools();

    const result = await call("getInboxItem", { id: item.id });

    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain("Approve the budget");
  });
});
