import { eq } from "drizzle-orm";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import {
  CONVERSATION_DETAIL_VERSION_HEADER,
  conversationChildAgentsReportSchema,
  conversationDetailReportSchema,
} from "@/api/schema";
import { setConversationTitle } from "@/conversations/sql/title";
import { historyItemFromPiMessage } from "@/core/history/items";
import { juniorConversations } from "@/db/schema";
import {
  spawnInput,
  parentConversationId,
  prepareParentConversation,
  prepareSlackParentConversation,
  slackSpawnInput,
  slackParentConversationId,
} from "../../../fixtures/child-agents";
import type { ConversationStore } from "@/conversations/store";
import { startChildAgent } from "../../../fixtures/child-agent-start";
import { createConversationWorkQueueTestAdapter } from "../../../fixtures/conversation-work";
import { signedInJuniorApi } from "../../../fixtures/viewer-api";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function requestDetail(conversationId: string, etag?: string) {
  return await createJuniorApi({ app: testApp() }).request(
    `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
    { headers: etag ? { [CONVERSATION_DETAIL_VERSION_HEADER]: etag } : {} },
  );
}

async function childAgentsRequest(conversationId: string) {
  // Sign in first, so a measured read counts only the report's statements.
  const api = await signedInJuniorApi(testApp(), "reader@example.com");
  return () =>
    api.request(
      `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/agents`,
    );
}

describe("conversation child agents API", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  // A child's update time is the time of its task in its mailbox.
  function spawn(
    conversationStore: ConversationStore,
    args: Omit<
      Parameters<typeof startChildAgent>[1],
      "actor" | "conversationStore" | "queue"
    >,
  ) {
    vi.useFakeTimers({ now: args.nowMs, toFake: ["Date"] });
    return startChildAgent(testApp(), {
      actor: slackSpawnInput.actor,
      conversationStore,
      queue: createConversationWorkQueueTestAdapter(),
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
    const { conversationStore } =
      await prepareSlackParentConversation(testApp());
    const reviewer = await spawn(conversationStore, {
      agentName: "reviewer",
      idempotencyKey: "child-agents-reviewer",
      nowMs: 1_000,
      parentConversationId: slackParentConversationId,
      task: "Review the plan.",
      title: "Plan review",
    });
    const stopped = await spawn(conversationStore, {
      idempotencyKey: "child-agents-stopped",
      nowMs: 2_000,
      parentConversationId: slackParentConversationId,
      task: "Read the private repo.",
      title: "Private repo read",
    });

    // Archived Threads and Tasks stay in the report.
    const thread = await spawn(conversationStore, {
      idempotencyKey: "child-agents-thread",
      kind: "thread",
      nowMs: 500,
      parentConversationId: slackParentConversationId,
      task: "Pair on the rollout with the team.",
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ archivedAt: new Date(4_000) })
      .where(eq(juniorConversations.conversationId, thread));
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({
        archivedAt: new Date(3_500),
        executionUpdatedAt: new Date(3_000),
        status: "stopped",
        stoppedAt: new Date(3_000),
      })
      .where(eq(juniorConversations.conversationId, stopped));

    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({
        durationMs: 42_000,
        usage: { cost: { total: 0.02 }, inputTokens: 900, outputTokens: 100 },
      })
      .where(eq(juniorConversations.conversationId, reviewer));
    // A nested child agent counts toward the reviewer, not only the root.
    const helper = await spawn(conversationStore, {
      idempotencyKey: "child-agents-reviewer-helper",
      nowMs: 1_500,
      parentConversationId: reviewer,
      task: "Check one claim.",
    });
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({
        durationMs: 8_000,
        usage: { cost: { total: 0.01 }, inputTokens: 300, outputTokens: 50 },
      })
      .where(eq(juniorConversations.conversationId, helper));

    const response = await expectSqlBudget(
      await childAgentsRequest(slackParentConversationId),
      // Each running child also checks, in one read, that its waiting task
      // comes from its parent and was sent after any stop. The tree states
      // of the children take one more read beside the metrics. The signed-in
      // viewer's access read runs beside the child list and ends one round
      // later.
      { statements: 9, serialRounds: 6 },
    );
    const reviewerDetail = conversationDetailReportSchema.parse(
      await (await requestDetail(reviewer)).json(),
    );

    expect(response.status).toBe(200);
    expect(
      conversationChildAgentsReportSchema.parse(await response.json()),
    ).toEqual({
      agents: [
        {
          archivedAt: new Date(3_500).toISOString(),
          conversationId: stopped,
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
          conversationId: reviewer,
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
          // The reviewer's Turn is queued.
          treeState: "working",
          updatedAt: new Date(1_000).toISOString(),
          watching: false,
        },
        {
          conversationId: thread,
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
      conversationId: slackParentConversationId,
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
    const { conversationStore } =
      await prepareSlackParentConversation(testApp());
    const reviewer = await spawn(conversationStore, {
      agentName: "reviewer",
      idempotencyKey: "agent-tree-reviewer",
      nowMs: 1_000,
      parentConversationId: slackParentConversationId,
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

    const root = conversationDetailReportSchema.parse(
      await (await requestDetail(slackParentConversationId)).json(),
    );
    const response = await requestDetail(helper);

    expect(root.agentTree).toBeUndefined();
    expect(response.status).toBe(200);
    expect(
      conversationDetailReportSchema.parse(await response.json()).agentTree,
    ).toEqual([
      {
        conversationId: slackParentConversationId,
        kind: "thread",
        label: root.displayTitle,
      },
      {
        conversationId: reviewer,
        kind: "task",
        label: "Plan review",
      },
      {
        agentType: "explore",
        conversationId: helper,
        fork: true,
        kind: "task",
        label: "Claim check",
      },
    ]);

    // An unchanged child answers 304. Renaming an ancestor changes the label
    // that the agent tree shows, so it changes the ETag.
    const etag = response.headers.get(CONVERSATION_DETAIL_VERSION_HEADER)!;
    expect((await requestDetail(helper, etag)).status).toBe(304);
    await setConversationTitle(
      testApp().sql,
      slackParentConversationId,
      "Renamed plan",
    );
    const renamed = await requestDetail(helper, etag);
    expect(renamed.status).toBe(200);
    expect(
      conversationDetailReportSchema.parse(await renamed.json()).agentTree?.[0],
    ).toEqual({
      conversationId: slackParentConversationId,
      kind: "thread",
      label: "Renamed plan",
    });
  });

  it("redacts child agent content from viewers without private access", async () => {
    const { conversationStore } = await prepareParentConversation(testApp());
    await addParentContext(parentConversationId);
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    const child = await startChildAgent(testApp(), {
      actor: spawnInput.actor,
      agentConfig: { agentType: "reviewer", fork: true },
      agentName: "private-reviewer",
      conversationStore,
      idempotencyKey: "child-agents-private",
      nowMs: 1_000,
      parentConversationId,
      queue: createConversationWorkQueueTestAdapter(),
      title: "Private plan review",
    });

    const response = await (await childAgentsRequest(parentConversationId))();
    const detail = await requestDetail(child);

    expect(
      conversationDetailReportSchema.parse(await detail.json()).agentTree?.[1],
    ).toEqual({
      conversationId: child,
      kind: "task",
      label: "Task",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      agents: [
        {
          archivedAt: null,
          conversationId: child,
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
      conversationId: parentConversationId,
    });
  });
});
