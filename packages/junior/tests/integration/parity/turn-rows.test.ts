// How a Turn starts and ends in the Conversation's events, and what a failing
// Turn leaves: its note, and its late input and own input for the next one.
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { juniorConversationEvents } from "@/db/schema";
import {
  calls,
  delegate,
  resultChild,
  rootPrompts,
  SPARE_STEPS,
  startAgent,
} from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const OTHER_TS = "1712345.000300";
const MODEL_DOWN = { text: "", error: { status: 400, message: "Bad request" } };

const ofType = (events: ConversationEvent[], type: string) =>
  events.filter((event) => event.type === type);

const testApp = useAppContext();

// For each turn_started row, the text of the Message at its thread context
// cursor. Seqs differ by engine, so the test compares what they point to.
async function threadContextTexts(conversationId: string) {
  const rows = await testApp()
    .sql.db()
    .select({
      seq: juniorConversationEvents.seq,
      type: juniorConversationEvents.type,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, conversationId))
    .orderBy(asc(juniorConversationEvents.seq));
  return rows
    .filter((row) => row.type === "turn_started")
    .map((row) => {
      const seq = (row.payload as Record<string, unknown>)[
        "threadContextThroughSeq"
      ];
      const at = rows.find((each) => each.seq === seq);
      return at && (at.payload as Record<string, unknown>)["text"];
    });
}

describe.each(ENGINES)("Turn rows on %s", { timeout: 30_000 }, (engine) => {
  describe("turn-lifecycle:turn-started-row", () => {
    it("writes one turn_started row after its input, listing the input's message id", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Done.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      const input = events.findIndex(
        (event) => event.type === "message" && event.payload["role"] === "user",
      );
      const started = ofType(events, "turn_started");
      expect(started).toHaveLength(1);
      expect(started[0]!.payload["inputMessageIds"]).toEqual([
        events[input]!.payload["messageId"],
      ]);
      expect(events.indexOf(started[0]!)).toBeGreaterThan(input);
    });

    it("points a Slack Turn's thread context through its own input", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.replyIn("check again", "Still green.");
      fixture.model.reply("All green.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "check again",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(
        await threadContextTexts(fixture.conversationId(THREAD_TS)),
      ).toEqual(["check the deploy", "check again"]);
    });

    it("points a web Turn's thread context before its own input", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.replyIn("Check again.", "Still green.");
      fixture.model.reply("All green.");

      const conversationId = await fixture.webMessage({
        text: "Check the deploy.",
      });
      await fixture.drain();
      await fixture.webMessage({ text: "Check again.", conversationId });
      await fixture.drain();

      expect(await threadContextTexts(conversationId)).toEqual([
        undefined,
        "All green.",
      ]);
    });
  });

  describe("model-prompt:assistant-thinking-level", () => {
    it("names the requested thinking level on each stored model reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("All green.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        ofType(events, "assistant_message").map(
          (event) =>
            JSON.parse(String(event.payload["message"]))["thinkingLevel"],
        ),
        // The fixture app's reasoning level.
      ).toEqual(["high"]);
    });
  });

  describe("turn-lifecycle:turn-ends-once", () => {
    it("records one end for each Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MODEL_DOWN, "Done.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "try again",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      const turnIds = ofType(events, "turn_started").map(
        (event) => event.payload["turnId"],
      );
      const ends = [
        ...ofType(events, "turn_completed"),
        ...ofType(events, "turn_failed"),
      ].map((event) => event.payload["turnId"]);
      expect(turnIds).toHaveLength(2);
      expect([...ends].sort()).toEqual([...turnIds].sort());
    });
  });

  describe("turn-lifecycle:turn-end-outcomes", () => {
    it("ends each Turn with the outcome of how it ended", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        "Answer.",
        { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
        MODEL_DOWN,
      );
      const ends = [];
      for (const ts of [THREAD_TS, LATER_TS, OTHER_TS]) {
        await fixture.mention({ text: "check the deploy", ts });
        await fixture.drain();
        const events = await fixture.events(fixture.conversationId(ts));
        ends.push(
          ...events
            .filter(
              ({ type }) => type === "turn_completed" || type === "turn_failed",
            )
            .map(({ type, payload }) => [
              type,
              payload["outcome"] ?? payload["failureCode"],
            ]),
        );
      }

      expect(ends).toEqual([
        ["turn_completed", "success"],
        ["turn_completed", "no_reply"],
        ["turn_failed", "model_execution_failed"],
      ]);
    });

    it("ends a child agent's Turn that reports itself blocked as blocked", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-STUCK." })),
      );
      fixture.model.replyIn(
        "TASK-STUCK",
        calls({
          name: "reportBlocked",
          arguments: { missing: "The deploy id." },
        }),
        ...SPARE_STEPS,
      );

      const prompts = await run();

      const child = resultChild(rootPrompts(prompts)[1]!).conversation_id;
      const outcomes = ofType(
        await fixture.events(child),
        "turn_completed",
      ).map(({ payload }) => payload["outcome"]);
      expect(outcomes).toEqual(["blocked"]);
    });
  });

  describe("model-prompt:provider-error-terminal", () => {
    it("replies with a reference and no provider text, then answers the next message", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MODEL_DOWN, "Back up.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "try again",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [failure, next] = fixture.slackPosts(THREAD_TS);
      expect(failure).toMatch(/Reference: `event_id=[0-9a-f]{32}`\.$/);
      expect(failure).not.toContain(MODEL_DOWN.error.message);
      expect(next).toBe("Back up.");
    });
  });

  describe("turn-lifecycle:final-attempt-fails-turn", () => {
    it("ends a failing Turn with one turn_failed row and one fallback reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MODEL_DOWN);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(ofType(events, "turn_failed")).toHaveLength(1);
      expect(ofType(events, "turn_completed")).toEqual([]);
      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain("rejected this request");
    });
  });

  describe("turn-lifecycle:failed-turn-late-input-kept", () => {
    it("runs input that came while a Turn was failing in the next Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      const failing = heldReply(MODEL_DOWN);
      fixture.model.reply(failing, "The logs are clean.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await failing.requested;
      await fixture.mention({
        text: "and the logs?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      failing.release();
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(2);
      expect(
        messageTexts(fixture.model.agentPrompts()[1]!).join("\n"),
      ).toContain("and the logs?");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("The logs are clean.");
    });
  });
  describe("model-prompt:refusal-without-fallback", () => {
    it("fails a refused request with the content-policy note, not the provider's text", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({
        text: "",
        error: {
          status: 400,
          message:
            "Invalid prompt: your prompt was flagged as potentially violating our usage policy.",
        },
      });

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(ofType(events, "turn_failed")).toHaveLength(1);
      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toEqual([expect.stringContaining("content policy")]);
      expect(posts[0]).not.toContain("flagged");
    });
  });

  describe("model-prompt:failed-turn-input-kept", () => {
    it("gives the next Turn the input of a Turn that failed on a model error", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MODEL_DOWN, "You asked about the canary.");

      await fixture.mention({
        text: "is the canary healthy?",
        ts: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({
        text: "what did I ask?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const next = messageTexts(fixture.model.agentPrompts().at(-1)!).join(
        "\n",
      );
      expect(next).toContain("is the canary healthy?");
      expect(next).toContain("what did I ask?");
    });
  });
});
