import { describe, expect, it } from "vitest";
import { createThreadWorkQueueTestAdapter } from "../../../../fixtures/thread-work";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";
import { useMainTurnEngine } from "../../../../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

describe("joinThread and leaveThread MCP tools", () => {
  it("leave acts on the viewer and cannot reach another person's Conversation", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000400",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000500",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const own = await call("leaveThread", {
      threadId: "slack:C123:1700000000.000400",
    });
    const other = await call("leaveThread", {
      threadId: "slack:C123:1700000000.000500",
    });

    expect(own.structuredContent).toEqual({ archivedAt: expect.any(String) });
    expect(await call("searchThreads")).toMatchObject({
      structuredContent: { threads: [] },
    });
    expect(other).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
  });

  it("joins a public root, and only then can the caller send a Message", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000600",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Shared incident",
    });
    const queue = createThreadWorkQueueTestAdapter();
    const call = await connectMcpTools(MCP_TEST_VIEWER, "", {
      threadWorkQueue: () => queue,
    });
    const send = () =>
      call("sendMessage", {
        threadId: "slack:C123:1700000000.000600",
        message: "Can I help?",
      });

    expect(await send()).toMatchObject({ isError: true });
    const joined = await call("joinThread", {
      threadId: "slack:C123:1700000000.000600",
    });

    expect(joined.structuredContent).toEqual({ archivedAt: null });
    expect((await send()).structuredContent).toMatchObject({
      status: "accepted",
    });
  });
});
