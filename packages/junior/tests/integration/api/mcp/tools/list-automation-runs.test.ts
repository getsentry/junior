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
  it("pages the runs of one Automation, newest first", async () => {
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

    const first = await call("listAutomationRuns", {
      id: "sched_viewer_digest",
      limit: 1,
    });
    expect(first.structuredContent).toMatchObject({
      runs: [{ executionId: "run-1", status: "failed" }],
      nextCursor: expect.any(String),
    });

    const second = await call("listAutomationRuns", {
      id: "sched_viewer_digest",
      cursor: (first.structuredContent as { nextCursor: string }).nextCursor,
      limit: 1,
    });
    expect(second.structuredContent).toEqual({
      runs: [expect.objectContaining({ executionId: "run-0" })],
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
