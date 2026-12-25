import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("stopThread MCP tool", () => {
  it("reports another person's Conversation as not found", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000400",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other incident",
    });
    const call = await connectMcpTools();

    const result = await call("stopThread", {
      threadId: "slack:C123:1700000000.000400",
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Thread not found." }],
    });
  });
});
