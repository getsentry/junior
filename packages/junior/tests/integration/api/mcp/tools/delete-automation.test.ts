import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import { seedMcpAutomation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

describe("deleteAutomation MCP tool", () => {
  it("deletes an Automation, and a second delete finds nothing", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_VIEWER,
      id: "sched_viewer_digest",
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const call = await connectMcpTools();

    const deleted = await call("deleteAutomation", {
      id: "sched_viewer_digest",
    });
    const again = await call("deleteAutomation", { id: "sched_viewer_digest" });

    expect(deleted.structuredContent).toEqual({
      id: "sched_viewer_digest",
      deleted: true,
    });
    expect(again).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Automation was not found." }],
    });
  });
});
