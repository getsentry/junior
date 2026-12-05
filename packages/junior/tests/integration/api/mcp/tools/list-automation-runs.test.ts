import { describe, expect, it } from "vitest";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpAutomation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("listAutomationRuns MCP tool", () => {
  it("lists the runs of one Automation, newest first, up to the limit", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_VIEWER,
      id: "sched_viewer_digest",
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const nowMs = Date.now();
    await recordAutomationExecution(testApp(), "sched_viewer_digest", {
      executionId: "run-0",
      nowMs: nowMs - 60_000,
    });
    await recordAutomationExecution(testApp(), "sched_viewer_digest", {
      executionId: "run-1",
      nowMs,
      status: "failed",
    });
    const call = await connectMcpTools();

    const all = await call("listAutomationRuns", { id: "sched_viewer_digest" });
    const newest = await call("listAutomationRuns", {
      id: "sched_viewer_digest",
      limit: 1,
    });

    expect(all.structuredContent).toMatchObject({
      runs: [
        { executionId: "run-1", status: "failed" },
        { executionId: "run-0", status: "completed" },
      ],
      truncated: false,
    });
    expect(newest.structuredContent).toMatchObject({
      runs: [{ executionId: "run-1" }],
      truncated: true,
    });
  });

  it("reports an Automation that the viewer cannot see as not found", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_OTHER_VIEWER,
      id: "sched_private_digest",
      instruction: "Post the private digest.",
      slackUserId: "U456",
      title: "Private digest",
      visibility: "private",
    });
    const call = await connectMcpTools();

    const result = await call("listAutomationRuns", {
      id: "sched_private_digest",
    });

    expect(result.isError).toBe(true);
  });
});
