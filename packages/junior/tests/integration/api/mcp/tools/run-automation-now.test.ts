import { describe, expect, it } from "vitest";
import { readScheduledAutomation } from "@/chat/scheduled-automations/tasks";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import { seedMcpAutomation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

describe("runAutomationNow MCP tool", () => {
  it("queues a run only with the automations:write scope", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_VIEWER,
      id: "sched_viewer_digest",
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const manageOnly = await connectMcpTools(
      MCP_TEST_VIEWER,
      "automations:read automations:manage",
    );
    const write = await connectMcpTools(MCP_TEST_VIEWER, "automations:write");

    const denied = await manageOnly("runAutomationNow", {
      id: "sched_viewer_digest",
    });
    const queued = await write("runAutomationNow", {
      id: "sched_viewer_digest",
    });

    expect(denied).toMatchObject({ isError: true });
    expect(queued.structuredContent).toMatchObject({
      id: "sched_viewer_digest",
      status: "active",
    });
    expect(
      (await readScheduledAutomation(testApp().sql.db(), "sched_viewer_digest"))
        ?.runNowAtMs,
    ).toEqual(expect.any(Number));
  });
});
