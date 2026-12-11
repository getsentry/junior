import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("stopThread MCP tool", () => {
  it("reports no work when no Turn is running", async () => {
    await seedMcpThread(testApp(), {
      conversationId: "slack:C123:1700000000.000300",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();

    const result = await call("stopThread", {
      threadId: "slack:C123:1700000000.000300",
    });

    expect(result.structuredContent).toEqual({
      threadId: "slack:C123:1700000000.000300",
      status: "no_work",
      stoppedInboundMessageIds: [],
      stoppedMessages: [],
    });
  });

  it("keeps the old name, input key, and output key until the next release", async () => {
    await seedMcpThread(testApp(), {
      conversationId: "slack:C123:1700000000.000300",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();

    const result = await call("stopConversation", {
      conversationId: "slack:C123:1700000000.000300",
    });

    expect(result.structuredContent).toEqual({
      threadId: "slack:C123:1700000000.000300",
      conversationId: "slack:C123:1700000000.000300",
      status: "no_work",
      stoppedInboundMessageIds: [],
      stoppedMessages: [],
    });
  });

  it("reports another person's Conversation as not found", async () => {
    await seedMcpThread(testApp(), {
      conversationId: "slack:C123:1700000000.000400",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const result = await call("stopThread", {
      threadId: "slack:C123:1700000000.000400",
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Conversation not found." }],
    });
  });
});
