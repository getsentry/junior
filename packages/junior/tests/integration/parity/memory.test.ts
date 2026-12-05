// Memory on both engines: passive extraction after a Turn, the explicit
// memory write tools, which work only from a public Conversation, and
// recall, which shows a memory once per Conversation history.
import { describe, expect, it } from "vitest";
import { toolResults } from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockRetrievalModels } from "../../fixtures/retrieval-models";

const THREAD_TS = "1712345.000100";
const PREFERENCE = "Prefers QA notes that mention database row checks.";
const STATED = "I prefer QA notes that mention database row checks.";
const WRITE_DISABLED =
  "Only a person's message in a public Conversation can write memory.";
const EXTRACTION = { disableRecall: true, disableExtraction: false };
const RECALL = { disableRecall: false, disableExtraction: true };
// A text that only the extraction request's schema has.
const EXTRACTION_SCHEMA = '"contradictedMemories"';
// A text that only the explicit write review request's schema has.
const REVIEW_SCHEMA = "Reject reason. Null when storing.";

const extracted = {
  memories: [
    {
      kind: "preference",
      canonicalFact: PREFERENCE,
      expiresAtMs: null,
      evidenceMessageIndices: [0],
      statesChange: false,
    },
  ],
  contradictedMemories: [],
};

// A catalog tool, so the model calls it through executeTool.
const createMemory = {
  name: "executeTool",
  arguments: {
    tool_name: "memory_createMemory",
    arguments: { content: "Remember that I prefer QA notes with row checks." },
  },
};

const stored = {
  decision: "store",
  kind: "preference",
  canonicalFact: PREFERENCE,
  expiresAtMs: null,
  reason: null,
};

const capturedMemories = (
  events: Array<{ type: string; payload: Record<string, unknown> }>,
) =>
  events.flatMap(({ payload }) =>
    payload["name"] === "memories_captured" ? [payload["content"]] : [],
  );

describe.each(ENGINES)("Memory on %s", { timeout: 30_000 }, (engine) => {
  describe("product-features:memory-passive-extraction", () => {
    it("stores a preference that a person states in a public channel", async () => {
      const fixture = await createEngineFixture({ engine, memory: EXTRACTION });
      fixture.model.reply("Noted.");
      fixture.model.replyObject(EXTRACTION_SCHEMA, extracted);

      await fixture.mention({ text: STATED, ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(capturedMemories(events)).toEqual([
        {
          archived: [],
          memories: [
            expect.objectContaining({
              content: PREFERENCE,
              kind: "preference",
              scope: "public",
            }),
          ],
        },
      ]);
    });

    it("extracts nothing from a direct message", async () => {
      const fixture = await createEngineFixture({ engine, memory: EXTRACTION });
      fixture.model.reply("Noted.");
      fixture.model.replyObject(EXTRACTION_SCHEMA, extracted);

      await fixture.directMessage({ text: STATED, ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(
        fixture.conversationId(THREAD_TS, "dm"),
      );
      expect(events.map(({ type }) => type)).toContain("message");
      expect(capturedMemories(events)).toEqual([]);
    });
  });

  describe("product-features:memory-explicit-write-public-only", () => {
    it("stores the memory that a person asks for in a public channel", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({ text: "", toolCalls: [createMemory] }, "Saved.");
      fixture.model.replyObject(REVIEW_SCHEMA, stored);

      await fixture.mention({
        text: "remember my QA note style",
        ts: THREAD_TS,
      });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts()[1]);
      expect(JSON.parse(result!)).toMatchObject({
        created: true,
        memory: { content: PREFERENCE },
      });
    });

    it("refuses a memory write in a direct message, with the reason", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({ text: "", toolCalls: [createMemory] }, "Sorry.");

      await fixture.directMessage({
        text: "remember my QA note style",
        ts: THREAD_TS,
      });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts()[1]);
      expect(result).toContain(WRITE_DISABLED);
    });
  });

  describe("product-features:memory-auto-recall", () => {
    it("shows a recalled memory once, not again in the next Turn", async () => {
      const fixture = await createEngineFixture({ engine, memory: RECALL });
      await mockRetrievalModels({ rerank: () => 0.9 });
      // Another Conversation stores the memory, so this one did not teach it.
      fixture.model.reply({ text: "", toolCalls: [createMemory] }, "Saved.");
      fixture.model.replyObject(REVIEW_SCHEMA, stored);
      await fixture.mention({
        text: "remember my QA note style",
        ts: "1712345.000900",
      });
      await fixture.drain();
      fixture.model.reply("First.", "Second.");

      await fixture.mention({
        text: "how do I write QA notes?",
        ts: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({
        text: "and the release notes?",
        threadTs: THREAD_TS,
        ts: "1712345.000200",
      });
      await fixture.drain();

      const recalled = (index: number) =>
        messageTexts(fixture.model.agentPrompts().at(index)!)
          .join("\n")
          .split(PREFERENCE).length - 1;
      // Turn 1 recalls it, and Turn 2 replays Turn 1's context only.
      expect(recalled(-2)).toBe(1);
      expect(recalled(-1)).toBe(1);
    });
  });
});
