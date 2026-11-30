import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it } from "vitest";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { createListAutomationRunsTool } from "@/chat/automations/tools/list-runs";
import { closeDb } from "@/chat/db";
import { patchConfig } from "../fixtures/config";
import { seedMcpAutomation } from "../fixtures/mcp-tools";

async function executeTool<TInput>(tool: any, input: TInput) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return await tool.execute(input, {} as any);
}

const ids = (result: { runs: Array<{ conversation_id: string }> }) =>
  result.runs.map((run) => run.conversation_id);

describe("listAutomationRuns", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("lists the other runs of its own Automation in any channel it may read", async () => {
    const nowMs = Date.now();
    const recordRun = async (args: {
      automationId: string;
      channelId: string;
      minutesAgo: number;
      status?: "completed" | "failed";
      visibility?: "private" | "public";
    }) => {
      const conversationId = `slack:${args.channelId}:${args.automationId}-${args.minutesAgo}`;
      await getAppContext().stores.conversations.recordActivity({
        conversationId,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: args.channelId,
        },
        nowMs: nowMs - args.minutesAgo * 60_000,
        source: "slack",
        title: `Digest in ${args.channelId}`,
        visibility: args.visibility ?? "public",
      });
      await recordAutomationExecution(getAppContext(), args.automationId, {
        conversationId,
        executionId: `${args.automationId}:${args.minutesAgo}`,
        nowMs: nowMs - args.minutesAgo * 60_000,
        ...(args.status ? { status: args.status } : undefined),
      });
      return conversationId;
    };
    for (const id of ["sched_digest", "sched_other"]) {
      await seedMcpAutomation({
        email: "list-automation-runs@example.com",
        id,
        instruction: "Post the digest.",
        slackUserId: "U123",
        title: id,
        visibility: "public",
      });
    }
    patchConfig({ dashboard: { baseURL: "https://junior.example.com" } });
    // The Automation moved from COLD to CNEW.
    const oldRun = await recordRun({
      automationId: "sched_digest",
      channelId: "COLD",
      minutesAgo: 60,
      status: "failed",
    });
    const newRun = await recordRun({
      automationId: "sched_digest",
      channelId: "CNEW",
      minutesAgo: 30,
    });
    await recordRun({
      automationId: "sched_digest",
      channelId: "CPRIVATE",
      minutesAgo: 20,
      visibility: "private",
    });
    const otherRun = await recordRun({
      automationId: "sched_other",
      channelId: "CNEW",
      minutesAgo: 10,
    });
    const currentRun = await recordRun({
      automationId: "sched_digest",
      channelId: "CNEW",
      minutesAgo: 0,
    });
    // A child agent of the current run lists its root's Automation.
    const child = "agent:digest-child";
    await getAppContext().stores.conversations.createChild({
      childConversationId: child,
      kind: "task",
      parentConversationId: currentRun,
      source: "slack",
      title: "Check for covering work",
    });

    const result = await executeTool(
      createListAutomationRunsTool({
        app: getAppContext(),
        conversationId: child,
        db: getAppContext().sql.db(),
      }),
      {},
    );

    expect(result.runs).toEqual([
      {
        conversation_id: newRun,
        run_at: expect.any(String),
        status: "completed",
        title: "Digest in CNEW",
        url: `https://junior.example.com/conversations/${encodeURIComponent(newRun)}`,
      },
      expect.objectContaining({ conversation_id: oldRun, status: "failed" }),
    ]);
    await expect(
      executeTool(
        createListAutomationRunsTool({
          app: getAppContext(),
          conversationId: oldRun,
          db: getAppContext().sql.db(),
        }),
        {
          query: "digest",
          after: new Date(nowMs - 45 * 60_000).toISOString(),
          limit: 1,
        },
      ),
    ).resolves.toSatisfy((page) => ids(page).join() === currentRun);
    // Outside a run, an id names the Automation.
    const outside = createListAutomationRunsTool({
      app: getAppContext(),
      conversationId: "slack:CNEW:no-run",
      db: getAppContext().sql.db(),
    });
    await expect(
      executeTool(outside, { automation_id: "sched_other" }),
    ).resolves.toSatisfy((page) => ids(page).join() === otherRun);
    await expect(executeTool(outside, {})).rejects.toThrow(
      "Pass `automation_id`",
    );
  });
});
