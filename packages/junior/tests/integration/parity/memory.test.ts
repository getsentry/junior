// Memory on both engines: passive extraction after a Turn, and the explicit
// memory write tools, which work only from a public Conversation.
import { describe, expect, it } from "vitest";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const PREFERENCE = "Prefers QA notes that mention database row checks.";
const STATED = "I prefer QA notes that mention database row checks.";
const WRITE_DISABLED =
  "Only a person's message in a public Conversation can write memory.";
const EXTRACTION = { disableRecall: true, disableExtraction: false };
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
      fixture.model.replyObject(REVIEW_SCHEMA, {
        decision: "store",
        kind: "preference",
        canonicalFact: PREFERENCE,
        expiresAtMs: null,
        reason: null,
      });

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
});
