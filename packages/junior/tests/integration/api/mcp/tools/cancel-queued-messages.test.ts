import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("cancelQueuedMessages MCP tool", () => {
  it("reports no cancelled messages when none wait", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000300",
      email: MCP_TEST_VIEWER,
      title: "Viewer incident",
    });
    const call = await connectMcpTools();

    const result = await call("cancelQueuedMessages", {
      threadId: "slack:C123:1700000000.000300",
    });

    expect(result.structuredContent).toEqual({
      cancelledCount: 0,
      cancelledInboundMessageIds: [],
      threadId: "slack:C123:1700000000.000300",
    });
  });
});
