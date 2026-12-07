// The `message_handled` rows of an ended Turn, which main's projection reads.
import { describe, expect, it } from "vitest";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";

// Each visible Message row and `message_handled` row, by role or Message.
function messageRows(events: ConversationEvent[]): string[] {
  const user = events.find(
    (event) => event.type === "message" && event.payload["role"] === "user",
  )?.payload["messageId"];
  return events.flatMap((event) => {
    if (event.type === "message") {
      return [`message:${String(event.payload["role"])}`];
    }
    if (event.type === "message_handled") {
      return [
        event.payload["messageId"] === user ? "handled:input" : "handled:reply",
      ];
    }
    return event.type === "turn_completed" || event.type === "turn_failed"
      ? [event.type]
      : [];
  });
}

describe.each(ENGINES)(
  "Handled Message rows on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:input-handled-rows", () => {
      it("marks the input handled before the reply's Message", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: "noted" });

        await fixture.mention({ text: "Reply with: noted", ts: THREAD_TS });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(messageRows(events)).toEqual([
          "message:user",
          "handled:input",
          "message:assistant",
          "handled:reply",
          "turn_completed",
        ]);
      });

      it("marks the input handled when the Turn ends without a reply", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
          { text: "" },
        );

        await fixture.mention({ text: "Do not reply.", ts: THREAD_TS });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
        expect(messageRows(events)).toEqual([
          "message:user",
          "handled:input",
          "turn_completed",
        ]);
      });
    });

    describe("turn-lifecycle:failed-turn-handled-rows", () => {
      it("marks the input and the failure notice handled when the Turn fails", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          error: { status: 400, message: "MODEL-REFUSED" },
        });

        await fixture.mention({ text: "Hi.", ts: THREAD_TS });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          expect.stringMatching(/rejected this request as invalid/),
        ]);
        expect(messageRows(events)).toEqual([
          "message:user",
          "handled:input",
          "message:assistant",
          "handled:reply",
          "turn_failed",
        ]);
      });
    });
  },
);
