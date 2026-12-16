import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { readThreadFeedFromSql } from "@/threads/list";
import { createSqlStore } from "@/threads/sql/store";
import { migrateSchema } from "@/threads/sql/migrations";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { insertEventRows, readEventCursor } from "@/thread-events/store";
import {
  createConfiguredJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";
import { expectStoredEventWatermark } from "../../../fixtures/event-watermark";

const testApp = useAppContext();

async function appendEvents(
  fixture: LocalJuniorSqlFixture,
  threadId: string,
  events: Array<{
    createdAtMs: number;
    payload: Record<string, unknown>;
    type: string;
  }>,
): Promise<void> {
  await insertEventRows(
    fixture.sql,
    threadId,
    await readEventCursor(fixture.sql, threadId),
    events.map((event) => ({ ...event, schemaVersion: 1 })),
  );
}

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
        .update(juniorThreads)
        .set({ usage: { inputTokens: 10 } })
        .where(eq(juniorThreads.threadId, "slack:C1:root"));
      const childAt = new Date(2_000);
      await fixture.sql
        .db()
        .insert(juniorThreads)
        .values({
          threadId: "advisor:child",
          parentThreadId: "slack:C1:root",
          rootThreadId: "slack:C1:root",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          usage: { outputTokens: 5 },
        });
      await fixture.sql
        .db()
        .insert(juniorThreads)
        .values({
          threadId: "advisor:stray-child",
          parentThreadId: "slack:C1:root",
          rootThreadId: "advisor:stray-child",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          usage: { outputTokens: 7 },
        });
      await appendEvents(fixture, "slack:C1:root", [
        {
          createdAtMs: 3_000,
          payload: {
            content: { costUsd: 0.0002, memories: [] },
            name: "memories_recalled",
            namespace: "memory",
            version: 1,
          },
          type: "structured_event",
        },
      ]);
      await appendEvents(fixture, "advisor:child", [
        {
          createdAtMs: 4_000,
          payload: { costUsd: 0.0003 },
          type: "guardian_action_reviewed",
        },
      ]);

      const feed = await readThreadFeedFromSql(testApp());

      expect(feed.threads.map((item) => item.threadId)).toEqual([
        "slack:C1:root",
      ]);
      expect(feed.threads[0]?.cumulativeUsage).toEqual({
        inputTokens: 10,
        outputTokens: 5,
      });
      expect(feed.threads[0]?.childAgentTotals).toEqual({
        auxiliaryCostUsd: 0.0003,
        count: 1,
        cumulativeDurationMs: 0,
        cumulativeUsage: { outputTokens: 5 },
      });
      expect(feed.threads[0]?.auxiliaryCosts).toEqual({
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

      const laterChildAt = new Date(5_000);
      await fixture.sql.db().insert(juniorThreads).values({
        threadId: "advisor:later-child",
        parentThreadId: "advisor:child",
        rootThreadId: "slack:C1:root",
        createdAt: laterChildAt,
        lastActivityAt: laterChildAt,
        updatedAt: laterChildAt,
        executionStatus: "idle",
      });
      await appendEvents(fixture, "slack:C1:root", [
        {
          createdAtMs: 6_000,
          payload: {
            content: { costUsd: 0.0001, memories: [] },
            name: "memories_recalled",
            namespace: "memory",
            version: 1,
          },
          type: "structured_event",
        },
      ]);
      await appendEvents(fixture, "advisor:later-child", [
        {
          createdAtMs: 7_000,
          payload: { costUsd: 0.0004 },
          type: "guardian_action_reviewed",
        },
      ]);

      const laterFeed = await readThreadFeedFromSql(testApp());

      expect(laterFeed.threads[0]?.childAgentTotals).toMatchObject({
        auxiliaryCostUsd: 0.0007,
      });
      expect(laterFeed.threads[0]?.auxiliaryCosts).toEqual({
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

      await fixture.sql
        .db()
        .delete(juniorThreadEvents)
        .where(eq(juniorThreadEvents.threadId, "slack:C1:root"));
      await appendEvents(fixture, "slack:C1:root", [
        {
          createdAtMs: 8_000,
          payload: { costUsd: 0.0005 },
          type: "turn_routed",
        },
        {
          createdAtMs: 9_000,
          payload: { role: "user", text: "again" },
          type: "message",
        },
      ]);

      await expectStoredEventWatermark(testApp(), "slack:C1:root");

      const purgedFeed = await readThreadFeedFromSql(testApp());

      expect(purgedFeed.threads[0]?.auxiliaryCosts).toEqual({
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
        .update(juniorThreads)
        .set({
          durationMs: 100,
          rootThreadId: null,
          usage: { inputTokens: 10 },
        })
        .where(eq(juniorThreads.threadId, "slack:C1:invalid-root"));
      const childAt = new Date(2_000);
      await fixture.sql
        .db()
        .insert(juniorThreads)
        .values({
          threadId: "advisor:invalid-root-child",
          parentThreadId: "slack:C1:invalid-root",
          rootThreadId: "slack:C1:invalid-root",
          createdAt: childAt,
          lastActivityAt: childAt,
          updatedAt: childAt,
          executionStatus: "idle",
          durationMs: 500,
          usage: { outputTokens: 50 },
        });
      await fixture.sql
        .db()
        .insert(juniorThreadEvents)
        .values([
          {
            threadId: "slack:C1:invalid-root",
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
            threadId: "advisor:invalid-root-child",
            createdAt: new Date(4_000),
            historyVersion: 1,
            payload: { costUsd: 0.0003 },
            seq: 0,
            type: "guardian_action_reviewed",
          },
        ]);

      const feed = await readThreadFeedFromSql(testApp());

      expect(feed.threads).toContainEqual(
        expect.objectContaining({
          threadId: "slack:C1:invalid-root",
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
