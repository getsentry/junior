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

describe("setAutomationLifecycle MCP tool", () => {
  it("pauses and resumes an Automation with the read revision", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_VIEWER,
      id: "sched_viewer_digest",
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const call = await connectMcpTools();
    const read = await call("getAutomation", { id: "sched_viewer_digest" });
    const { revision } = (
      read.structuredContent as { settings: { revision: string } }
    ).settings;

    const paused = await call("setAutomationLifecycle", {
      id: "sched_viewer_digest",
      action: "pause",
      revision,
    });
    const resumed = await call("setAutomationLifecycle", {
      id: "sched_viewer_digest",
      action: "resume",
      revision: (paused.structuredContent as { revision: string }).revision,
    });

    expect(paused.structuredContent).toMatchObject({ status: "paused" });
    expect(resumed.structuredContent).toMatchObject({ status: "active" });
  });
});
