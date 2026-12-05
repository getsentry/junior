// Open Conversations about the same work in a person's first request, on
// each engine.
import type { AppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { useAppContext } from "../../fixtures/app-context";
import { storeConversationMetadataFixture } from "../../fixtures/conversation-metadata";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockRetrievalModels } from "../../fixtures/retrieval-models";

const testApp = useAppContext();

const THREAD_TS = "1712345.000500";
const KAFKA_CONVERSATION_ID = "slack:CKAFKA:1700000000.100000";
const LUNCH_CONVERSATION_ID = "slack:CLUNCH:1700000000.200000";
const RELATED_CONTEXT = "These open conversations may be about the same work";

// A public Conversation that another person started, with a summary.
async function recordOpenConversation(
  app: AppContext,
  input: {
    channelId: string;
    conversationId: string;
    summary: string;
    title: string;
  },
): Promise<void> {
  await app.stores.conversations.recordActivity({
    conversationId: input.conversationId,
    channelName: input.channelId.toLowerCase(),
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: input.channelId,
    },
    nowMs: Date.now(),
    source: "slack",
    title: input.title,
    visibility: "public",
  });
  await storeConversationMetadataFixture(app.sql.db(), {
    conversationId: input.conversationId,
    summary: input.summary,
    throughSeq: 1,
  });
}

async function recordKafkaWork() {
  await recordOpenConversation(testApp(), {
    channelId: "CKAFKA",
    conversationId: KAFKA_CONVERSATION_ID,
    summary: "Someone is fixing the Kafka consumer lag in the ingest worker.",
    title: "Kafka consumer lag",
  });
}

describe.each(ENGINES)(
  "Related conversations on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:related-conversations-first-request", () => {
      it("shows open work on the same topic on a person's first request only", async () => {
        await recordKafkaWork();
        await recordOpenConversation(testApp(), {
          channelId: "CLUNCH",
          conversationId: LUNCH_CONVERSATION_ID,
          summary: "The team lunch moved to Friday.",
          title: "Kafka lunch and learn",
        });
        const fixture = await createEngineFixture({ engine });
        // The reranker keeps only the Conversation about the same work.
        const rerankRequests = await mockRetrievalModels({
          rerank: (_query, document) =>
            /consumer lag/i.test(document) ? 0.9 : 0.1,
        });
        fixture.model.reply("On it.", "Checked.");
        const prompt = () =>
          JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages);

        await fixture.mention({
          text: "Can you fix the Kafka consumer lag?",
          ts: THREAD_TS,
        });
        await fixture.drain();
        const first = prompt();
        expect(first).toContain(RELATED_CONTEXT);
        expect(first).toContain(`- conversation_id: ${KAFKA_CONVERSATION_ID}`);
        expect(first).toContain("title: Kafka consumer lag");
        expect(first).not.toContain(LUNCH_CONVERSATION_ID);
        expect(rerankRequests).toHaveLength(1);

        await fixture.threadMessage({
          text: "Also check the retry settings for the Kafka consumer lag.",
          ts: "1712345.000501",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        // The second Turn does not search again. Only the first Turn's
        // context in history has the block.
        expect(rerankRequests).toHaveLength(1);
        expect(prompt().split(RELATED_CONTEXT)).toHaveLength(2);
      });

      it("runs the Turn without related conversations when reranking fails", async () => {
        await recordKafkaWork();
        const fixture = await createEngineFixture({ engine });
        const rerankRequests = await mockRetrievalModels({
          rerank: () => undefined,
        });
        fixture.model.reply("On it.");

        await fixture.mention({
          text: "Can you fix the Kafka consumer lag?",
          ts: THREAD_TS,
        });
        await fixture.drain();

        expect(rerankRequests.length).toBeGreaterThan(0);
        expect(
          JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages),
        ).not.toContain(RELATED_CONTEXT);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("On it.");
      });
    });
  },
);
