import { afterEach, describe, expect, it } from "vitest";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import {
  closeDb,
  getConversationEventStore,
  getConversationStore,
  getDb,
  getSqlExecutor,
} from "@/chat/db";
import { embedConversationEvents } from "@/chat/conversations/event-embedding";
import { backfillEventSearchIndex } from "@/chat/conversations/event-search-backfill";
import { storeConversationEventLexemes } from "@/chat/conversations/event-lexemes";
import { forgetStatisticsWhenTestEnds } from "../fixtures/postgres/statistics";
import { expectReadBudget } from "../fixtures/sql-budget";

const CONVERSATION_ID = "slack:C123:1700000000.500000";
const OTHER_CONVERSATION_IDS = [1, 2, 3, 4].map(
  (index) => `slack:C123:1700000000.50000${index}`,
);
// The size of the default embedding model, so a vector row fills most of a
// page as in a deployment.
const DIMENSIONS = 1_536;
const EVENTS = 400;
// Old plans read each event of the Conversation: hundreds of buffers here.
const READ_BUDGET = {
  sharedBuffers: 20,
  table: "junior_conversation_event_lexemes",
};
const INDEXED_TABLES = [
  "junior_conversation_events",
  "junior_conversation_event_lexemes",
  "junior_conversation_event_embeddings",
];
const embedder: PluginEmbedder = {
  model: "test-embedding",
  provider: "test",
  async embedTexts({ texts }) {
    return {
      dimensions: DIMENSIONS,
      model: "test-embedding",
      provider: "test",
      vectors: texts.map((_, index) =>
        Array.from({ length: DIMENSIONS }, (_, axis) => (index + axis) % 7),
      ),
    };
  },
};

// Words of one event that no other event has, so its stored lexemes are
// large enough for Postgres to keep out of line.
function eventText(event: number): string {
  return Array.from({ length: 1_000 }, (_, word) => `e${event}w${word}`).join(
    " ",
  );
}

describe("event search reads", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("finds events that miss a vector without a read of each event", async () => {
    // Other Conversations hold most rows of each table, as in a deployment.
    for (const [index, conversationId] of [
      CONVERSATION_ID,
      ...OTHER_CONVERSATION_IDS,
    ].entries()) {
      await getConversationStore().recordActivity({
        conversationId,
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        nowMs: Date.now() - index,
        source: "slack",
        visibility: "public",
      });
      await getConversationEventStore().append(
        conversationId,
        Array.from({ length: EVENTS }, (_, event) => ({
          createdAtMs: event + 1,
          data: {
            type: "message" as const,
            messageId: `m-${event}`,
            role: "assistant" as const,
            // Some events have no text, so they have empty lexemes.
            text:
              event % 10 === 0
                ? "\n"
                : conversationId === CONVERSATION_ID
                  ? eventText(event)
                  : `Build step ${event} passed.`,
          },
        })),
      );
      await storeConversationEventLexemes(getDb(), conversationId);
      await expect(
        embedConversationEvents(getDb(), embedder, conversationId, {
          maxEvents: EVENTS,
        }),
      ).resolves.toBe(EVENTS * 0.9);
    }
    // Autovacuum keeps statistics and the visibility map of old rows in a
    // deployment, so an index read needs no row.
    forgetStatisticsWhenTestEnds(INDEXED_TABLES);
    await getSqlExecutor().execute(
      `VACUUM ANALYZE ${INDEXED_TABLES.join(", ")}`,
    );

    // Every event with text has a vector, so the reads find none.
    await expect(
      expectReadBudget(
        () => embedConversationEvents(getDb(), embedder, CONVERSATION_ID),
        READ_BUDGET,
      ),
    ).resolves.toBe(0);
    await expect(
      expectReadBudget(
        () =>
          backfillEventSearchIndex({
            db: getDb(),
            deadlineMs: Date.now() + 10_000,
            embedder,
            nowMs: Date.now(),
            pass: { after: null, conversations: 0, events: 0, skipped: 0 },
          }),
        READ_BUDGET,
      ),
    ).resolves.toMatchObject({ run: { lexemes: 0, vectors: 0 } });
  });
});
