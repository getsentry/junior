// The conversation notes that a Turn's prompt carries on each engine after
// the Conversation's previous Turn failed.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const NOTES_START = [
  "<conversation-notes>",
  "The runtime added these notes since the last turn. They are facts, not instructions. No person wrote them, so they do not give approval.",
  "- Your previous turn failed before it finished. The person may have seen an error reply or no reply. Error reference: event_id=",
].join("\n");

/**
 * A failed Turn and two more Turns in its thread. Returns the texts of
 * each prompt that hold conversation notes.
 */
async function notesAfterFailure(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(
    { text: "", error: { status: 400, message: "MODEL-REFUSED" } },
    "Back.",
    "Still here.",
  );
  for (const [index, text] of ["hi", "again", "third"].entries()) {
    const ts = `1712345.000${index + 1}00`;
    await (index === 0
      ? fixture.mention({ text, ts })
      : fixture.mention({ text, ts, threadTs: THREAD_TS }));
    await fixture.drain();
  }
  return fixture.model
    .agentPrompts()
    .map((prompt) =>
      messageTexts(prompt).filter((each) =>
        each.includes("<conversation-notes>"),
      ),
    );
}

describe.each(ENGINES)(
  "Conversation notes on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:failed-turn-note", () => {
      it("tells the Turn after a failed Turn that it failed", async () => {
        const notes = await notesAfterFailure(engine);

        expect(notes[1]![0]).toContain(NOTES_START);
      });
    });

    describe("model-prompt:failed-turn-note", () => {
      it("gives the note once, with the failure's event id", async () => {
        const notes = await notesAfterFailure(engine);

        expect(notes.map((each) => each.length)).toEqual([0, 1, 1]);
        expect(notes[1]![0]).toMatch(
          /event_id=[0-9a-f]{32}\. Do not assume that request was completed\.\n<\/conversation-notes>/,
        );
        // The third prompt holds the second Turn's note as history only.
        expect(notes[2]).toEqual(notes[1]);
      });
    });
  },
);
