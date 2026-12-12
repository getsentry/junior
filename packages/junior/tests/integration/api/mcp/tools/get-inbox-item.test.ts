import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { snoozeInboxItems } from "@/inbox/snoozes/store";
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
import { signedInViewer } from "../../../../fixtures/user";

const testApp = useAppContext();

/** Read Inbox items over REST, as the iOS app does. */
function connectInboxRoutes() {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), MCP_TEST_VIEWER));
    await next();
  });
  api.route("/", createJuniorApi({ app: testApp(), waitUntil: () => {} }));
  return async (id: string) =>
    await (
      await api.request(
        `http://localhost/api/inbox-items/${encodeURIComponent(id)}`,
      )
    ).json();
}

const THREAD_ID = "slack:C123:1700000000.000500";

describe("getInboxItem MCP tool", () => {
  it("returns an Inbox item that the viewer can act on", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    const item = await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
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
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    const notice = await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      kind: "notice",
      title: "Release review replied",
    });
    const forEveryoneAndViewer = await seedMcpInboxItem(testApp(), {
      assignedToEveryone: true,
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Approve the rollout",
    });
    // The dashboard badge counts only items that name the viewer.
    const forEveryoneOnly = await seedMcpInboxItem(testApp(), {
      assignedToEveryone: true,
      conversationId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      namesViewer: false,
      title: "Approve the canary",
    });
    const snoozed = await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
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

    const read = connectInboxRoutes();
    expect(await read(notice.id)).toMatchObject({ needsViewer: false });
    expect(await read(forEveryoneAndViewer.id)).toMatchObject({
      needsViewer: true,
    });
    expect(await read(forEveryoneOnly.id)).toMatchObject({
      needsViewer: false,
    });
    expect(await read(snoozed.id)).toMatchObject({ needsViewer: false });
  });

  it("refuses another person's private Inbox item", async () => {
    await seedMcpThread(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Budget review",
      visibility: "private",
    });
    const item = await seedMcpInboxItem(testApp(), {
      conversationId: THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Approve the budget",
    });
    const call = await connectMcpTools();

    const result = await call("getInboxItem", { id: item.id });

    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain("Approve the budget");
  });
});
