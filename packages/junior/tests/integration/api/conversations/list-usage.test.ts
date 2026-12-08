import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { readConversationFeedFromSql } from "@/conversations/list";
import { createSqlStore } from "@/conversations/sql/store";
import { migrateSchema } from "@/conversations/sql/migrations";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation list API usage rollup", () => {
  test("excludes children from the feed and rolls their usage into the root", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    try {
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        conversationId: "slack:C1:root",
        destination: {
          platform: "slack" as const,
          teamId: "T1",
          channelId: "C1",
        },
        nowMs: 1_000,
        source: "slack",
      });
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({ usage: { inputTokens: 10 } })
        .where(eq(juniorConversations.conversationId, "slack:C1:root"));
      const childAt = new Date(2_000);
      await fixture.sql
        .db()
        .insert(juniorConversations)
        .values({
          conversationId: "advisor:child",
          parentConversationId: "slack:C1:root",
          rootConversationId: "slack:C1:root",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          usage: { outputTokens: 5 },
        });
      // A parent link to the root with another root is not part of its tree.
      await fixture.sql
        .db()
        .insert(juniorConversations)
        .values({
          conversationId: "advisor:stray-child",
          parentConversationId: "slack:C1:root",
          rootConversationId: "advisor:stray-child",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          usage: { outputTokens: 7 },
        });
      await fixture.sql
        .db()
        .insert(juniorConversationEvents)
        .values([
          {
            conversationId: "slack:C1:root",
            createdAt: new Date(3_000),
            historyVersion: 1,
            payload: {
              content: { costUsd: 0.0002, memories: [] },
              name: "memories_recalled",
              namespace: "memory",
              version: 1,
            },
            seq: 0,
            type: "structured_event",
          },
          {
            conversationId: "advisor:child",
            createdAt: new Date(4_000),
            historyVersion: 1,
            payload: { costUsd: 0.0003 },
            seq: 0,
            type: "guardian_action_reviewed",
          },
        ]);

      const feed = await readConversationFeedFromSql(testApp());

      expect(feed.conversations.map((item) => item.conversationId)).toEqual([
        "slack:C1:root",
      ]);
      expect(feed.conversations[0]?.cumulativeUsage).toEqual({
        inputTokens: 10,
        outputTokens: 5,
      });
      expect(feed.conversations[0]?.childAgentTotals).toEqual({
        auxiliaryCostUsd: 0.0003,
        count: 1,
        cumulativeDurationMs: 0,
        cumulativeUsage: { outputTokens: 5 },
      });
      expect(feed.conversations[0]?.auxiliaryCosts).toEqual({
        costUsd: 0.0005,
        operations: [
          {
            costUsd: 0.0003,
            events: 1,
            name: "guardian_action_reviewed",
            namespace: "junior",
          },
          {
            costUsd: 0.0002,
            events: 1,
            name: "memories_recalled",
            namespace: "memory",
          },
        ],
      });

      // Later reads add only events after the cached seqs, including the
      // events of a child agent that started after the first read.
      const laterChildAt = new Date(5_000);
      await fixture.sql.db().insert(juniorConversations).values({
        conversationId: "advisor:later-child",
        parentConversationId: "advisor:child",
        rootConversationId: "slack:C1:root",
        createdAt: laterChildAt,
        lastActivityAt: laterChildAt,
        updatedAt: laterChildAt,
        executionStatus: "idle",
      });
      await fixture.sql
        .db()
        .insert(juniorConversationEvents)
        .values([
          {
            conversationId: "slack:C1:root",
            createdAt: new Date(6_000),
            historyVersion: 1,
            payload: {
              content: { costUsd: 0.0001, memories: [] },
              name: "memories_recalled",
              namespace: "memory",
              version: 1,
            },
            seq: 1,
            type: "structured_event",
          },
          {
            conversationId: "advisor:later-child",
            createdAt: new Date(7_000),
            historyVersion: 1,
            payload: { costUsd: 0.0004 },
            seq: 0,
            type: "guardian_action_reviewed",
          },
        ]);

      const laterFeed = await readConversationFeedFromSql(testApp());

      expect(laterFeed.conversations[0]?.childAgentTotals).toMatchObject({
        auxiliaryCostUsd: 0.0007,
      });
      expect(laterFeed.conversations[0]?.auxiliaryCosts).toEqual({
        costUsd: 0.001,
        operations: [
          {
            costUsd: 0.0007,
            events: 2,
            name: "guardian_action_reviewed",
            namespace: "junior",
          },
          {
            costUsd: 0.0003,
            events: 2,
            name: "memories_recalled",
            namespace: "memory",
          },
        ],
      });

      // A purged root gets new events under the same id, with seq starting
      // again at 0. Its totals start again, even when its last seq is the
      // cached one again. A purge stamps its time as it deletes the events.
      await fixture.sql
        .db()
        .delete(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, "slack:C1:root"));
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({ transcriptPurgedAt: new Date(7_000) })
        .where(eq(juniorConversations.conversationId, "slack:C1:root"));
      await fixture.sql
        .db()
        .insert(juniorConversationEvents)
        .values([
          {
            conversationId: "slack:C1:root",
            createdAt: new Date(8_000),
            historyVersion: 1,
            payload: { costUsd: 0.0005 },
            seq: 0,
            type: "turn_routed",
          },
          {
            conversationId: "slack:C1:root",
            createdAt: new Date(9_000),
            historyVersion: 1,
            payload: { role: "user", text: "again" },
            seq: 1,
            type: "message",
          },
        ]);

      const purgedFeed = await readConversationFeedFromSql(testApp());

      expect(purgedFeed.conversations[0]?.auxiliaryCosts).toEqual({
        costUsd: 0.0012,
        operations: [
          {
            costUsd: 0.0007,
            events: 2,
            name: "guardian_action_reviewed",
            namespace: "junior",
          },
          {
            costUsd: 0.0005,
            events: 1,
            name: "turn_routed",
            namespace: "junior",
          },
        ],
      });
    } finally {
      await fixture.close();
    }
  });

  test("does not return partial tree metrics for an invalid root", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    try {
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        conversationId: "slack:C1:invalid-root",
        destination: {
          platform: "slack" as const,
          teamId: "T1",
          channelId: "C1",
        },
        nowMs: 1_000,
        source: "slack",
      });
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({
          durationMs: 100,
          rootConversationId: null,
          usage: { inputTokens: 10 },
        })
        .where(eq(juniorConversations.conversationId, "slack:C1:invalid-root"));
      const childAt = new Date(2_000);
      await fixture.sql
        .db()
        .insert(juniorConversations)
        .values({
          conversationId: "advisor:invalid-root-child",
          parentConversationId: "slack:C1:invalid-root",
          rootConversationId: "slack:C1:invalid-root",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          durationMs: 500,
          usage: { outputTokens: 50 },
        });
      await fixture.sql
        .db()
        .insert(juniorConversationEvents)
        .values([
          {
            conversationId: "slack:C1:invalid-root",
            createdAt: new Date(3_000),
            historyVersion: 1,
            payload: {
              content: { costUsd: 0.0002, memories: [] },
              name: "memories_recalled",
              namespace: "memory",
              version: 1,
            },
            seq: 0,
            type: "structured_event",
          },
          {
            conversationId: "advisor:invalid-root-child",
            createdAt: new Date(4_000),
            historyVersion: 1,
            payload: { costUsd: 0.0003 },
            seq: 0,
            type: "guardian_action_reviewed",
          },
        ]);

      const feed = await readConversationFeedFromSql(testApp());

      expect(feed.conversations).toContainEqual(
        expect.objectContaining({
          conversationId: "slack:C1:invalid-root",
          cumulativeDurationMs: 100,
          cumulativeUsage: { inputTokens: 10 },
          auxiliaryCosts: {
            costUsd: 0.0002,
            operations: [
              {
                costUsd: 0.0002,
                events: 1,
                name: "memories_recalled",
                namespace: "memory",
              },
            ],
          },
        }),
      );
    } finally {
      await fixture.close();
    }
  });
});
