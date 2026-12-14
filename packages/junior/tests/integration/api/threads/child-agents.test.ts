import { eq } from "drizzle-orm";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import {
  THREAD_DETAIL_VERSION_HEADER,
  threadChildAgentsReportSchema,
  threadDetailReportSchema,
} from "@/api/schema";
import { setThreadTitle } from "@/threads/sql/title";
import { historyItemFromPiMessage } from "@/core/history/items";
import { juniorThreads } from "@/db/schema";
import {
  spawnInput,
  parentThreadId,
  prepareParentThread,
  prepareSlackParentThread,
  slackSpawnInput,
  slackParentThreadId,
} from "../../../fixtures/child-agents";
import type { ThreadStore } from "@/threads/store";
import { startChildAgent } from "../../../fixtures/child-agent-start";
import { createThreadWorkQueueTestAdapter } from "../../../fixtures/thread-work";
import { signedInJuniorApi } from "../../../fixtures/viewer-api";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function requestDetail(conversationId: string, etag?: string) {
  return await createJuniorApi({ app: testApp() }).request(
    `http://localhost/api/threads/${encodeURIComponent(conversationId)}`,
    { headers: etag ? { [THREAD_DETAIL_VERSION_HEADER]: etag } : {} },
  );
}

async function childAgentsRequest(conversationId: string) {
  // Sign in first, so a measured read counts only the report's statements.
  const api = await signedInJuniorApi(testApp(), "reader@example.com");
  return () =>
    api.request(
      `http://localhost/api/threads/${encodeURIComponent(conversationId)}/agents`,
    );
}

describe("conversation child agents API", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  // A child's update time is the time of its task in its mailbox.
  function spawn(
    conversationStore: ThreadStore,
    args: Omit<
      Parameters<typeof startChildAgent>[1],
      "actor" | "conversationStore" | "queue"
    >,
  ) {
    vi.useFakeTimers({ now: args.nowMs, toFake: ["Date"] });
    return startChildAgent(testApp(), {
      actor: slackSpawnInput.actor,
      conversationStore,
      queue: createThreadWorkQueueTestAdapter(),
      ...args,
    });
  }

  // A fork spawn reads its parent's history, so the parent needs some.
  async function addParentContext(conversationId: string) {
    await testApp().stores.events.append(conversationId, [
      {
        data: historyItemFromPiMessage(
          {
            role: "user",
            content: [{ type: "text", text: "Parent context." }],
            timestamp: 1,
          },
          { authority: "instruction" },
        ),
        createdAtMs: 1,
      },
    ]);
  }

  it("returns child agent state from each child's Conversation", async () => {
    const { conversationStore } = await prepareSlackParentThread(testApp());
    const reviewer = await spawn(conversationStore, {
      agentName: "reviewer",
      idempotencyKey: "child-agents-reviewer",
      nowMs: 1_000,
      parentConversationId: slackParentThreadId,
      task: "Review the plan.",
      title: "Plan review",
    });
    const stopped = await spawn(conversationStore, {
      idempotencyKey: "child-agents-stopped",
      nowMs: 2_000,
      parentConversationId: slackParentThreadId,
      task: "Read the private repo.",
      title: "Private repo read",
    });

    // Archived Threads and Tasks stay in the report.
    const thread = await spawn(conversationStore, {
      idempotencyKey: "child-agents-thread",
      kind: "thread",
      nowMs: 500,
      parentConversationId: slackParentThreadId,
      task: "Pair on the rollout with the team.",
    });
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ archivedAt: new Date(4_000) })
      .where(eq(juniorThreads.conversationId, thread));
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({
        archivedAt: new Date(3_500),
        executionUpdatedAt: new Date(3_000),
        status: "stopped",
        stoppedAt: new Date(3_000),
      })
      .where(eq(juniorThreads.conversationId, stopped));

    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({
        durationMs: 42_000,
        usage: { cost: { total: 0.02 }, inputTokens: 900, outputTokens: 100 },
      })
      .where(eq(juniorThreads.conversationId, reviewer));
    // A nested child agent counts toward the reviewer, not only the root.
    const helper = await spawn(conversationStore, {
      idempotencyKey: "child-agents-reviewer-helper",
      nowMs: 1_500,
      parentConversationId: reviewer,
      task: "Check one claim.",
    });
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({
        durationMs: 8_000,
        usage: { cost: { total: 0.01 }, inputTokens: 300, outputTokens: 50 },
      })
      .where(eq(juniorThreads.conversationId, helper));

    // The reviewer's Turn started. The Thread's Turn still waits in the
    // queue, so it has no start.
    await testApp().stores.events.append(reviewer, [
      {
        data: {
          type: "turn_started",
          turnId: "child-agents-reviewer-turn",
          inputMessageIds: ["child-agents-reviewer"],
          surface: "internal",
        },
        createdAtMs: 1_200,
      },
    ]);

    const response = await expectSqlBudget(
      await childAgentsRequest(slackParentThreadId),
      // Each running child also checks, in one read, that its waiting task
      // comes from its parent and was sent after any stop. The tree states
      // of the children take one more read beside the metrics. The signed-in
      // viewer's access read runs beside the child list and ends one round
      // later.
      { statements: 9, serialRounds: 6 },
    );
    const reviewerDetail = threadDetailReportSchema.parse(
      await (await requestDetail(reviewer)).json(),
    );

    expect(response.status).toBe(200);
    expect(threadChildAgentsReportSchema.parse(await response.json())).toEqual({
      agents: [
        {
          archivedAt: new Date(3_500).toISOString(),
          threadId: stopped,
          cumulativeDurationMs: 0,
          kind: "task",
          status: "stopped",
          title: "Private repo read",
          treeState: "stopped",
          updatedAt: new Date(3_000).toISOString(),
          watching: false,
        },
        {
          childAgentTotals: {
            count: 1,
            cumulativeDurationMs: 8_000,
            cumulativeUsage: {
              cost: { total: 0.01 },
              inputTokens: 300,
              outputTokens: 50,
            },
          },
          archivedAt: null,
          threadId: reviewer,
          cumulativeDurationMs: 50_000,
          cumulativeUsage: {
            cost: { total: 0.03 },
            inputTokens: 1_200,
            outputTokens: 150,
          },
          kind: "task",
          name: "reviewer",
          status: "working",
          title: "Plan review",
          treeState: "working",
          updatedAt: new Date(1_000).toISOString(),
          watching: false,
          workingSince: new Date(1_200).toISOString(),
        },
        {
          threadId: thread,
          cumulativeDurationMs: 0,
          kind: "thread",
          status: "working",
          title: null,
          archivedAt: new Date(4_000).toISOString(),
          treeState: "working",
          updatedAt: new Date(500).toISOString(),
          watching: false,
        },
      ],
      threadId: slackParentThreadId,
    });
    expect(reviewerDetail).toMatchObject({
      childAgentTotals: { count: 1, cumulativeDurationMs: 8_000 },
      cumulativeDurationMs: 50_000,
      cumulativeUsage: {
        cost: { total: 0.03 },
        inputTokens: 1_200,
        outputTokens: 150,
      },
    });
  });

  it("returns the agent tree of a nested child Conversation", async () => {
    const { conversationStore } = await prepareSlackParentThread(testApp());
    const reviewer = await spawn(conversationStore, {
      agentName: "reviewer",
      idempotencyKey: "agent-tree-reviewer",
      nowMs: 1_000,
      parentConversationId: slackParentThreadId,
      title: "Plan review",
    });
    await addParentContext(reviewer);
    const helper = await spawn(conversationStore, {
      agentConfig: { agentType: "explore", fork: true },
      idempotencyKey: "agent-tree-helper",
      nowMs: 2_000,
      parentConversationId: reviewer,
      task: "Check one claim.",
      title: "Claim check",
    });

    const root = threadDetailReportSchema.parse(
      await (await requestDetail(slackParentThreadId)).json(),
    );
    const response = await requestDetail(helper);

    expect(root.agentTree).toBeUndefined();
    expect(response.status).toBe(200);
    expect(
      threadDetailReportSchema.parse(await response.json()).agentTree,
    ).toEqual([
      {
        threadId: slackParentThreadId,
        kind: "thread",
        label: root.displayTitle,
      },
      {
        threadId: reviewer,
        kind: "task",
        label: "Plan review",
      },
      {
        agentType: "explore",
        threadId: helper,
        fork: true,
        kind: "task",
        label: "Claim check",
      },
    ]);

    // An unchanged child answers 304. Renaming an ancestor changes the label
    // that the agent tree shows, so it changes the ETag.
    const etag = response.headers.get(THREAD_DETAIL_VERSION_HEADER)!;
    expect((await requestDetail(helper, etag)).status).toBe(304);
    await setThreadTitle(testApp().sql, slackParentThreadId, "Renamed plan");
    const renamed = await requestDetail(helper, etag);
    expect(renamed.status).toBe(200);
    expect(
      threadDetailReportSchema.parse(await renamed.json()).agentTree?.[0],
    ).toEqual({
      threadId: slackParentThreadId,
      kind: "thread",
      label: "Renamed plan",
    });
  });

  it("redacts child agent content from viewers without private access", async () => {
    const { conversationStore } = await prepareParentThread(testApp());
    await addParentContext(parentThreadId);
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    const child = await startChildAgent(testApp(), {
      actor: spawnInput.actor,
      agentConfig: { agentType: "reviewer", fork: true },
      agentName: "private-reviewer",
      conversationStore,
      idempotencyKey: "child-agents-private",
      nowMs: 1_000,
      parentConversationId: parentThreadId,
      queue: createThreadWorkQueueTestAdapter(),
      title: "Private plan review",
    });

    const response = await (await childAgentsRequest(parentThreadId))();
    const detail = await requestDetail(child);

    expect(
      threadDetailReportSchema.parse(await detail.json()).agentTree?.[1],
    ).toEqual({
      threadId: child,
      kind: "task",
      label: "Task",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      agents: [
        {
          archivedAt: null,
          threadId: child,
          cumulativeDurationMs: 0,
          kind: "task",
          redacted: true,
          status: "working",
          // Status shows no content, so a redacted row keeps it.
          treeState: "working",
          updatedAt: new Date(1_000).toISOString(),
          watching: false,
        },
      ],
      threadId: parentThreadId,
    });
  });
});
