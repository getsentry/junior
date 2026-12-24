import { desc, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { InputMessage } from "@/core/turn/input-messages";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorTurnInbox,
} from "@/db/schema";
import { persistThreadMessageWindow } from "@/threads/messages";
import {
  isTurnStarted,
  turnThreadContextCursor,
} from "@/threads/actions/thread-context";
import {
  calls,
  delegate,
  resultChild,
  rootPrompts,
  SPARE_STEPS,
  startAgent,
} from "../fixtures/agent-teams";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { failFirstEventInsert } from "../fixtures/event-insert-fault";
import { createEngineFixture, type ThreadEvent } from "../fixtures/engine";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const OTHER_TS = "1712345.000300";
const MODEL_DOWN = { text: "", error: { status: 400, message: "Bad request" } };

const ofType = (events: ThreadEvent[], type: string) =>
  events.filter((event) => event.type === type);

const testApp = useAppContext();

async function threadContextTexts(threadId: string) {
  const app = testApp();
  const { events } = await app.stores.events.query(threadId, { limit: 100 });
  return await Promise.all(
    events.filter(isTurnStarted).map(async (started) => {
      const seq = await turnThreadContextCursor(app, threadId, started);
      const at = events.find((event) => event.seq === seq);
      return at?.data.type === "message" ? at.data.text : undefined;
    }),
  );
}

describe("Turn rows", { timeout: 30_000 }, () => {
  describe("turn-lifecycle:turn-started-row", () => {
    it("writes one turn_started row after its input, listing the input's message id", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Done.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.threadId(THREAD_TS));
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

    it("writes the Message of an input saved before the deploy with only the old payload fields", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("All green.", "All green.");
      const db = testApp().sql.db();
      const userMessage = async (threadId: string) => {
        const events = await fixture.events(threadId);
        const message = events.find(
          (event) =>
            event.type === "message" && event.payload["role"] === "user",
        );
        return {
          payload: { ...message?.payload, messageId: undefined },
          started: ofType(events, "turn_started").map(
            (event) => event.payload["inputMessageIds"],
          ),
          messageId: message?.payload["messageId"],
        };
      };

      const current = await fixture.webMessage({ text: "Check the deploy." });
      await fixture.drain();
      let message: InputMessage | undefined;
      fixture.beforeWakes(async () => {
        if (message) return;
        const [input] = await db
          .select({ id: juniorTurnInbox.id, payload: juniorTurnInbox.payload })
          .from(juniorTurnInbox)
          .where(ne(juniorTurnInbox.threadId, current));
        if (!input) return;
        const { message: saved, ...payload } = input.payload as Record<
          string,
          unknown
        > & { message: InputMessage };
        message = saved;
        await db
          .update(juniorTurnInbox)
          .set({
            payload: {
              ...payload,
              compat__messageId: saved.messageId,
              compat__message: {
                authorIdentityId: saved.authorIdentityId,
                meta: saved.meta,
              },
            },
          })
          .where(eq(juniorTurnInbox.id, input.id));
      });
      const legacy = await fixture.webMessage({ text: "Check the deploy." });
      await fixture.drain();

      const expected = await userMessage(current);
      const actual = await userMessage(legacy);
      expect(message).toBeDefined();
      expect(actual.messageId).toBe(message?.messageId);
      expect(actual.payload).toEqual(expected.payload);
      expect(actual.started).toEqual([[message?.messageId]]);
    });

    it("moves a Thread's activity when an input is saved, before a Turn takes it", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        "All green.",
        "Still green.",
        "Web green.",
        "Web still green.",
      );
      const db = testApp().sql.db();
      const lastActivityAt = async (threadId: string) =>
        (
          await db
            .select({ at: juniorThreads.lastActivityAt })
            .from(juniorThreads)
            .where(eq(juniorThreads.threadId, threadId))
        )[0]!.at;

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.threadId(THREAD_TS);
      const before = await lastActivityAt(threadId);
      await fixture.advanceTime(60);
      await fixture.mention({
        text: "check again",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      const userMessages = ofType(await fixture.events(threadId), "message")
        .filter((event) => event.payload["role"] === "user")
        .map((event) => event.payload["text"]);

      expect(userMessages).toEqual(["check the deploy"]);
      expect((await lastActivityAt(threadId)).getTime()).toBeGreaterThan(
        before.getTime(),
      );
      await fixture.drain();

      const webThreadId = await fixture.webMessage({ text: "Check the web." });
      await fixture.drain();
      const webBefore = await lastActivityAt(webThreadId);
      let atWake: Date | undefined;
      fixture.beforeWakes(async () => {
        atWake ??= await lastActivityAt(webThreadId);
      });
      await fixture.advanceTime(60);
      await fixture.webMessage({ threadId: webThreadId, text: "Check again." });
      await fixture.drain();
      expect(atWake!.getTime()).toBeGreaterThan(webBefore.getTime());
    });

    it("writes a take's input Message and its Thread projection in the same commit as its turn_started", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("All green.");
      const rootThreadId = fixture.threadId(THREAD_TS);
      const app = testApp();
      const projection = async () => {
        const [thread] = await app.sql
          .db()
          .select({ lastMessageAt: juniorThreads.lastMessageAt })
          .from(juniorThreads)
          .where(eq(juniorThreads.threadId, rootThreadId));
        const events = await fixture.events(rootThreadId);
        return {
          lastMessageAt: thread?.lastMessageAt ?? null,
          messages: ofType(events, "message").length,
        };
      };
      await failFirstEventInsert(app.sql, "new.type = 'turn_started'");
      const afterFailedTake: unknown[] = [];
      fixture.beforeWakes(async () => {
        const [counter] = (await app.sql.query(
          "select is_called from fail_event_insert_count",
        )) as Array<{ is_called: boolean }>;
        if (counter?.is_called && afterFailedTake.length === 0) {
          afterFailedTake.push(await projection());
        }
      });

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      expect(afterFailedTake).toEqual([{ lastMessageAt: null, messages: 0 }]);
      await expect(projection()).resolves.toEqual({
        lastMessageAt: expect.any(Date),
        messages: 2,
      });
      const events = await fixture.events(rootThreadId);
      expect(ofType(events, "turn_started")).toHaveLength(1);
    });

    it("points a Slack Turn's thread context through its own input", async () => {
      const fixture = await createEngineFixture();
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

      expect(await threadContextTexts(fixture.threadId(THREAD_TS))).toEqual([
        "check the deploy",
        "check again",
      ]);
    });

    it("points a web Turn's thread context before its own input", async () => {
      const fixture = await createEngineFixture();
      fixture.model.replyIn("Check again.", "Still green.");
      fixture.model.reply("All green.");

      const threadId = await fixture.webMessage({
        text: "Check the deploy.",
      });
      await fixture.drain();
      await fixture.webMessage({
        text: "Check again.",
        threadId,
      });
      await fixture.drain();

      expect(await threadContextTexts(threadId)).toEqual([
        undefined,
        "All green.",
      ]);
    });

    it("gives a main-era Turn with no stored cursor no thread context cursor", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("All green.");
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.threadId(THREAD_TS);
      await testApp().stores.events.append(threadId, [
        {
          createdAtMs: Date.now(),
          data: {
            type: "turn_started",
            turnId: "turn_1712345_000150",
            inputMessageIds: ["1712345.000150"],
          },
        },
      ]);

      expect(await threadContextTexts(threadId)).toEqual([
        "check the deploy",
        undefined,
      ]);
    });

    it("points a Turn's thread context only into the window after a message compaction", async () => {
      const fixture = await createEngineFixture();
      fixture.model.replyIn("Check again.", "Still green.");
      fixture.model.reply("All green.");

      const threadId = await fixture.webMessage({
        text: "Check the deploy.",
      });
      await fixture.drain();
      const [last] = await testApp()
        .sql.db()
        .select({ seq: juniorThreadEvents.seq })
        .from(juniorThreadEvents)
        .where(eq(juniorThreadEvents.threadId, threadId))
        .orderBy(desc(juniorThreadEvents.seq))
        .limit(1);
      await persistThreadMessageWindow(testApp(), {
        threadId,
        historyFromSeq: last!.seq + 1,
      });
      await fixture.webMessage({
        text: "Check again.",
        threadId,
      });
      await fixture.drain();

      expect(await threadContextTexts(threadId)).toEqual([
        undefined,
        undefined,
      ]);
    });
  });

  describe("model-prompt:assistant-thinking-level", () => {
    it("names the requested thinking level on each stored model reply", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("All green.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(
        ofType(events, "assistant_message").map(
          (event) =>
            JSON.parse(String(event.payload["message"]))["thinkingLevel"],
        ),
      ).toEqual(["high"]);
    });
  });

  describe("turn-lifecycle:turn-ends-once", () => {
    it("records one end for each Turn", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(MODEL_DOWN, "Done.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "try again",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.threadId(THREAD_TS));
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
      const fixture = await createEngineFixture();
      fixture.model.reply(
        "Answer.",
        { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
        MODEL_DOWN,
      );
      const ends = [];
      for (const ts of [THREAD_TS, LATER_TS, OTHER_TS]) {
        await fixture.mention({ text: "check the deploy", ts });
        await fixture.drain();
        const events = await fixture.events(fixture.threadId(ts));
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
        ["turn_failed", "model_failed"],
      ]);
    });

    it("ends a child agent's Turn that reports itself blocked as blocked", async () => {
      const { fixture, run } = await delegate(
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

      const child = resultChild(rootPrompts(prompts)[1]!).thread_id;
      const outcomes = ofType(
        await fixture.events(child),
        "turn_completed",
      ).map(({ payload }) => payload["outcome"]);
      expect(outcomes).toEqual(["blocked"]);
    });
  });

  describe("model-prompt:provider-error-terminal", () => {
    it("replies with a reference and no provider text, then answers the next message", async () => {
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
      fixture.model.reply(MODEL_DOWN);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(ofType(events, "turn_failed")).toHaveLength(1);
      expect(ofType(events, "turn_completed")).toEqual([]);
      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain("rejected this request");
    });
  });

  describe("turn-lifecycle:failed-turn-late-input-kept", () => {
    it("runs input that came while a Turn was failing in the next Turn", async () => {
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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

      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(ofType(events, "turn_failed")).toHaveLength(1);
      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toEqual([expect.stringContaining("content policy")]);
      expect(posts[0]).not.toContain("flagged");
    });
  });

  describe("model-prompt:failed-turn-input-kept", () => {
    it("gives the next Turn the input of a Turn that failed on a model error", async () => {
      const fixture = await createEngineFixture();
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
