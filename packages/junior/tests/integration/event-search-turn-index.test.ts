import { afterEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  closeDb,
  getConversationEventStore,
  getConversationStore,
} from "@/chat/db";
import { indexConversationEvents } from "@/chat/conversations/event-embedding";
import { backfillEventSearchIndex } from "@/chat/conversations/event-search-backfill";
import { SEARCHABLE_EVENT_TYPES } from "@/chat/conversations/event-search-text";
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { CONVERSATION_WORK_MAX_RETRIES } from "@/chat/task-execution/store";
import {
  juniorConversationEventEmbeddings,
  juniorConversationEventLexemes,
  juniorConversationEvents,
} from "@/db/schema";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { slackSpawnInput } from "../fixtures/child-agents";
import { runHeartbeatAfterLeasesExpire } from "../fixtures/conversation-work";
import { mockEmbeddings } from "../fixtures/retrieval-models";
import {
  createHarness,
  finishRun,
  startThread,
} from "../fixtures/thread-input";
import { getAppContext } from "@/app/context";

describe("event search index of ended Turns", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("indexes the events of every ended Turn of a child agent without the backfill", async () => {
    const harness = await createHarness();
    // Searchable events of one Conversation, and those with stored lexemes.
    const indexed = async (conversationId: string) => {
      const [events, lexemes] = await Promise.all([
        getAppContext()
          .sql.db()
          .select({ seq: juniorConversationEvents.seq })
          .from(juniorConversationEvents)
          .where(
            and(
              eq(juniorConversationEvents.conversationId, conversationId),
              inArray(juniorConversationEvents.type, [
                ...SEARCHABLE_EVENT_TYPES,
              ]),
            ),
          ),
        getAppContext()
          .sql.db()
          .select({ seq: juniorConversationEventLexemes.seq })
          .from(juniorConversationEventLexemes)
          .where(
            eq(juniorConversationEventLexemes.conversationId, conversationId),
          ),
      ]);
      return { events: events.length, lexemes: lexemes.length };
    };
    try {
      // A Thread runs no session tasks, so the event search task skips it.
      const threadId = await startThread(harness, "index-thread");
      // A backfill run during the Turn skips the Thread: the Turn indexes
      // its events when it ends.
      let duringTurn: { lexemes: number; running: number } | undefined;
      harness.onRun(async (run) => {
        const backfill = await backfillEventSearchIndex(getAppContext(), {
          db: getAppContext().sql.db(),
          deadlineMs: Date.now() + 10_000,
          nowMs: Date.now(),
          pass: { after: null, conversations: 0, events: 0, skipped: 0 },
        });
        duringTurn = {
          lexemes: (await indexed(threadId)).lexemes,
          running: backfill.run.running,
        };
        return await finishRun(run);
      });
      await harness.drain(threadId);
      expect(duringTurn).toEqual({ lexemes: 0, running: 1 });
      const thread = await indexed(threadId);
      expect(thread.events).toBeGreaterThan(0);
      expect(thread.lexemes).toBe(thread.events);

      // A Task whose every try fails.
      const { childConversationId: taskId } = await spawnChildAgent(
        getAppContext(),
        {
          ...slackSpawnInput,
          idempotencyKey: `index-failed-task:${harness.agentName}`,
          kind: "task",
          parentToolCallId: "index-failed-task",
          parentTurnId: "index-failed-task",
        },
        {
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        },
      );
      harness.onRun(undefined);
      for (let tries = 0; tries < CONVERSATION_WORK_MAX_RETRIES; tries++) {
        await harness.drain(taskId);
        await runHeartbeatAfterLeasesExpire(harness.queue);
      }
      const task = await indexed(taskId);
      expect(task.events).toBeGreaterThan(0);
      expect(task.lexemes).toBe(task.events);

      // A Turn that ends with more events than one run embeds stores every
      // vector, without the backfill.
      const longTurnId = "slack:C123:1700000000.500000";
      await getConversationStore().recordActivity({
        conversationId: longTurnId,
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        nowMs: Date.now(),
        source: "slack",
        visibility: "public",
      });
      await getConversationEventStore().append(
        longTurnId,
        Array.from({ length: 600 }, (_, index) => ({
          createdAtMs: index + 1,
          data: {
            type: "message" as const,
            messageId: `m-long-${index}`,
            role: "assistant" as const,
            text: `Deploy step ${index} passed.`,
          },
        })),
      );
      mockEmbeddings(() => [1, 0]);
      await indexConversationEvents(getAppContext(), {
        conversationId: longTurnId,
        embeddingModelId: "test-embedding-model",
        turnId: "turn-long",
      });
      const vectors = await getAppContext()
        .sql.db()
        .select({ seq: juniorConversationEventEmbeddings.seq })
        .from(juniorConversationEventEmbeddings)
        .where(
          eq(juniorConversationEventEmbeddings.conversationId, longTurnId),
        );
      expect(await indexed(longTurnId)).toEqual({ events: 600, lexemes: 600 });
      expect(vectors).toHaveLength(600);
    } finally {
      await disconnectStateAdapter();
      await harness.close();
    }
  });
});
