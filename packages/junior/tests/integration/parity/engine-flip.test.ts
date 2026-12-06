// A deploy that flips `JUNIOR_TURN_ENGINE` leaves the old engine's work in
// flight, as queue sends stay on the deployment that sent them. What the new
// engine's deployment then does to the Conversation reaches both engines.
import fs from "node:fs/promises";
import path from "node:path";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { eq, max } from "drizzle-orm";
import {
  acceptedConversationMessageSchema,
  conversationDetailReportSchema,
  conversationEventPageSchema,
} from "@/api/schema";
import {
  cancelConversationPendingMessagesResponseSchema,
  conversationPendingMessagesReportSchema,
} from "@/api/schema/conversation-pending-messages";
import { juniorConversationReadPositions } from "@/db/schema/conversation-read-positions";
import { juniorConversationEvents } from "@/db/schema/conversation-events";
import { useAppContext } from "../../fixtures/app-context";
import {
  calculateContextCompactionTriggerTokens,
  calculateContextInputLimitTokens,
} from "@/chat/services/context-budget";
import {
  heldReply,
  messageTexts,
  REFUSAL_FALLBACK_MODEL,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { failTurnWrites } from "../../fixtures/turn-write-fault";
import { sessionTaskPlugin } from "../../fixtures/session-task-plugin";
import { ticketsPlugin } from "../../fixtures/tickets-plugin";
import { mswServer } from "../../msw/server";

const testApp = useAppContext();
const THREAD_TS = "1712345.009300";
const STOP_TS = "1712345.009400";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const CONTEXT_WINDOW = 40_000;
const LOG_LINE = "deploy log line\n\n";

/**
 * A reply that brings its model call's usage, which the emulator counts as
 * one token per four characters, to the middle of the compaction range. The
 * next Turn then compacts its history before its first request.
 */
function historyToCompact(prompt: AgentPrompt): string {
  const trigger = calculateContextCompactionTriggerTokens({
    contextWindow: CONTEXT_WINDOW,
  });
  const limit = calculateContextInputLimitTokens({
    contextWindow: CONTEXT_WINDOW,
  });
  const requestChars =
    prompt.system.length +
    JSON.stringify({ messages: prompt.messages, tools: prompt.tools }).length;
  const chars = Math.floor((trigger + limit) / 2) * 4 - requestChars;
  return LOG_LINE.repeat(Math.ceil(chars / LOG_LINE.length));
}

async function webPost(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

async function pendingReport(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(`${path}/pending-messages`, {
    method: "GET",
  });
  return conversationPendingMessagesReportSchema.parse(await response.json());
}

async function conversationStatus(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(path, { method: "GET" });
  return conversationDetailReportSchema.parse(await response.json()).status;
}

describe.each(ENGINES)(
  "a Conversation across a flip from %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:slack-redelivery-dedupe-across-flip", () => {
      it("takes a Slack retry that reaches the new engine as the input the old engine saved", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first, "AGAIN");
        const mention = await fixture.mention({
          text: "OLD-ASK",
          ts: THREAD_TS,
        });
        await first.requested;

        fixture.flipEngine();
        const receipts = () =>
          fixture.slackReactions(THREAD_TS).filter((name) => name === "eyes");
        const before = receipts().length;
        await fixture.settleNewWork(() =>
          fixture.retry(mention.event, mention.eventId),
        );
        first.release();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE"]);
        // The new engine knows the message is saved, so it adds no receipt.
        expect(receipts()).toHaveLength(before);
      });

      // Only core records the keys that it saved for the other engine.
      it.runIf(engine === "core")(
        "drops a retry after a flip when only an earlier retry recorded the saved key",
        async () => {
          const fixture = await createEngineFixture({
            engine,
            flippable: true,
          });
          fixture.model.reply("OLD-DONE");
          // Injected fault: the state store refuses the record of the saved
          // key, after the input's commit.
          let refuseRecord = true;
          const set = fixture.state.set.bind(fixture.state);
          vi.spyOn(fixture.state, "set").mockImplementation(
            async (key, value, ttlMs) => {
              if (refuseRecord && key.includes(":core-saved:")) {
                throw new Error("state write failed");
              }
              return await set(key, value, ttlMs);
            },
          );
          const mention = {
            type: "app_mention",
            user: TEST_USER_ID,
            channel: TEST_CHANNEL_ID,
            text: `<@${TEST_BOT_USER_ID}> OLD-ASK`,
            ts: fixture.slackTs(THREAD_TS),
            event_ts: fixture.slackTs(THREAD_TS),
          };
          await expect(fixture.slackEvent(mention)).rejects.toThrow("503");
          refuseRecord = false;
          // Slack sends the event again after the failed ack, and once more
          // after the flip.
          await fixture.retry(mention, "EvOLDASK");
          await fixture.drain();
          fixture.flipEngine();
          await fixture.retry(mention, "EvOLDASK");
          await fixture.drain();

          expect(fixture.model.agentRequests()).toBe(1);
          expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE"]);
        },
      );
    });

    describe("intake:web-retry-across-flip", () => {
      it("marks a web message read when its retry after a flip loses its wake", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.reply("FIRST-DONE", "AGAIN-DONE");
        const first = await webPost(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
        });
        await fixture.drain();
        const path = `/api/conversations/${encodeURIComponent(first.conversationId)}`;
        const again = { idempotencyKey: "again", message: "WEB-AGAIN" };
        await webPost(fixture, `${path}/messages`, again);
        // The reply comes after the read position that the send moved.
        await fixture.drain();

        fixture.flipEngine();
        fixture.failNextWake();
        await fixture
          .webRequest(`${path}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(again),
          })
          .catch(() => undefined);
        await fixture.drain();

        const db = testApp().sql.db();
        const [read] = await db
          .select({ lastReadSeq: juniorConversationReadPositions.lastReadSeq })
          .from(juniorConversationReadPositions)
          .where(
            eq(
              juniorConversationReadPositions.conversationId,
              first.conversationId,
            ),
          );
        const [last] = await db
          .select({ seq: max(juniorConversationEvents.seq) })
          .from(juniorConversationEvents)
          .where(
            eq(juniorConversationEvents.conversationId, first.conversationId),
          );
        expect(read?.lastReadSeq).toBe(last?.seq);
        expect(fixture.model.agentRequests()).toBe(2);
      });
    });

    describe("turn-lifecycle:stop-across-flip", () => {
      it("ends the old engine's Turn on a stop that reaches the new engine", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first);
        await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain("OLD-DONE");
        const outcomes = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        )
          .filter((event) => event.type === "turn_completed")
          .map((event) => event.payload["outcome"]);
        expect(outcomes).toEqual(["cancelled"]);
      });

      // Main holds a person's message while core's Turn runs, so main's stop
      // finds work too.
      it.runIf(engine === "core")(
        "stops both engines on a redelivery of a stop whose old-engine stop failed",
        async () => {
          const fixture = await createEngineFixture({
            engine,
            flippable: true,
          });
          const first = heldReply("OLD-DONE");
          fixture.model.reply(first);
          await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
          await first.requested;
          fixture.flipEngine();
          await fixture.mention({
            text: "NEW-ASK",
            ts: "1712345.009350",
            threadTs: THREAD_TS,
          });

          // Injected fault: the database refuses the old engine's cancel.
          const fault = await failTurnWrites(
            testApp().sql,
            "update",
            "new.state = 'cancelled'",
          );
          const stop = {
            type: "message",
            channel_type: "channel",
            user: TEST_USER_ID,
            text: "stop",
            channel: TEST_CHANNEL_ID,
            ts: fixture.slackTs(STOP_TS),
            event_ts: fixture.slackTs(STOP_TS),
            thread_ts: fixture.slackTs(THREAD_TS),
          };
          await expect(fixture.slackEvent(stop)).rejects.toThrow("503");
          await fault.release();
          // Slack sends the stop message again after the failed ack.
          await fixture.retry(stop, "EvSTOP");
          first.release();
          await fixture.drain();

          expect(fixture.slackPosts(THREAD_TS)).not.toContain("OLD-DONE");
          expect(fixture.model.agentRequests()).toBe(1);
          const outcomes = (
            await fixture.events(fixture.conversationId(THREAD_TS))
          )
            .filter((event) => event.type === "turn_completed")
            .map((event) => event.payload["outcome"]);
          expect(outcomes).toEqual(["cancelled", "cancelled"]);
        },
      );
    });

    describe("turn-lifecycle:stop-holds-automated-input", () => {
      // Known gap from main: the stop saves main's pending timer as a held
      // message, which only main's Turns read, so core's next Turn loses it.
      it(
        "keeps a timer that waits in a Turn of its own at a stop after a flip, as a note for the next person Turn",
        { fails: engine === "main" },
        async () => {
          const fixture = await createEngineFixture({
            engine,
            flippable: true,
            limits: { eventWaitMs: 0 },
          });
          fixture.model.reply("OLD-DONE", "Back.");
          // The old engine's reply post waits, so on core the timer's Turn
          // waits for the first Turn's end work and does not start.
          let posted!: () => void;
          const postRequested = new Promise<void>((resolve) => {
            posted = resolve;
          });
          let release!: () => void;
          const released = new Promise<void>((resolve) => {
            release = resolve;
          });
          mswServer.use(
            http.post(
              "https://slack.com/api/chat.postMessage",
              async () => {
                posted();
                await released;
                // Falls through to the Slack handler, which records the post.
                return undefined;
              },
              { once: true },
            ),
          );
          await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
          await postRequested;
          const conversationId = fixture.conversationId(THREAD_TS);
          await fixture.settleNewWork(() =>
            fixture.timerFires({ conversationId, intent: "TIMER-QUEUED" }),
          );

          fixture.flipEngine();
          await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
          release();
          await fixture.drain();
          await fixture.mention({
            text: "NEW-ASK",
            ts: "1712345.009500",
            threadTs: THREAD_TS,
          });
          await fixture.drain();

          expect(fixture.model.agentRequests()).toBe(2);
          const prompt = messageTexts(
            fixture.model.agentPrompts().at(-1)!,
          ).join("\n");
          expect(prompt.split("TIMER-QUEUED")).toHaveLength(2);
        },
      );
    });

    describe("turn-lifecycle:queued-across-flip", () => {
      it("lists and cancels the messages that wait on both sides of a flip", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "FIRST-DONE");
        const first = await webPost(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
        });
        await step.requested;
        const path = `/api/conversations/${encodeURIComponent(first.conversationId)}`;
        const old = await webPost(fixture, `${path}/messages`, {
          idempotencyKey: "old",
          message: "WEB-OLD",
        });

        fixture.flipEngine();
        const later = await webPost(fixture, `${path}/messages`, {
          idempotencyKey: "new",
          message: "WEB-NEW",
        });
        const pending = await pendingReport(fixture, path);
        const cancelled = cancelConversationPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(`${path}/pending-messages`, {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ receivedBefore: pending.generatedAt }),
            })
          ).json(),
        );
        step.release();
        await fixture.drain();

        // Oldest first, whichever engine holds each.
        expect(pending.messages.map((message) => message.messageId)).toEqual([
          old.messageId,
          later.messageId,
        ]);
        expect([...cancelled.cancelledInboundMessageIds].sort()).toEqual(
          [old.messageId, later.messageId].sort(),
        );
        const read = fixture.model
          .agentPrompts()
          .flatMap((prompt) => messageTexts(prompt))
          .join("\n");
        expect(read).not.toContain("WEB-OLD");
        expect(read).not.toContain("WEB-NEW");
      });

      // The old engine's Turn still runs, so neither engine's cancel settles
      // the status: core's (`settleDroppedWork`) or main's (`endedWork`).
      it("keeps the Conversation working when a cancel drops only the new engine's input", async () => {
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
        });
        const step = heldReply("FIRST-DONE");
        fixture.model.reply(step);
        const first = await webPost(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
        });
        await step.requested;
        const path = `/api/conversations/${encodeURIComponent(first.conversationId)}`;

        fixture.flipEngine();
        const later = await webPost(fixture, `${path}/messages`, {
          idempotencyKey: "new",
          message: "WEB-NEW",
        });
        await fixture.webRequest(`${path}/pending-messages`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboundMessageIds: [later.messageId] }),
        });
        const status = await conversationStatus(fixture, path);
        step.release();
        await fixture.drain();

        expect(status).toBe("working");
        expect(fixture.model.agentRequests()).toBe(1);
      });
    });

    describe("delivery:turn-end-task-across-flip", () => {
      it("runs the session tasks of a Turn that ends after a flip", async () => {
        const { plugin, runs } = sessionTaskPlugin();
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          plugins: [plugin],
        });
        const first = heldReply("The deploy finished.");
        fixture.model.reply(first);
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        first.release();
        await fixture.drain();

        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({
          conversationId: fixture.conversationId(THREAD_TS),
          transcript: [
            { role: "user", text: "is the deploy done?" },
            { role: "assistant", text: "The deploy finished." },
          ],
        });
      });
    });

    describe("model-prompt:kept-system-prompt-across-flip", () => {
      it("keeps the old engine's system prompt on the new engine's next Turn", async () => {
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          referenceFiles: { "WORLD.md": "OLD-WORLD" },
        });
        fixture.model.reply("One.", "Two.", "Three.");
        const conversationId = await fixture.webMessage({ text: "FIRST" });
        await fixture.drain();

        // A deploy that changes the system prompt also flips the engine.
        await fs.writeFile(path.join(fixture.home!, "WORLD.md"), "NEW-WORLD");
        fixture.flipEngine();
        await fixture.webMessage({ text: "SECOND", conversationId });
        await fixture.drain();
        await fixture.webMessage({ text: "OTHER" });
        await fixture.drain();

        const [first, second, other] = fixture.model.agentPrompts();
        expect(first!.system).toContain("OLD-WORLD");
        expect(second!.system).toBe(first!.system);
        // A new Conversation takes the deploy's prompt.
        expect(other!.system).toContain("NEW-WORLD");
      });
    });

    describe("delivery:step-facts-across-flip", () => {
      it("reads the old engine's step facts on the new engine", async () => {
        vi.stubEnv("AI_REFUSAL_FALLBACK_MODEL", REFUSAL_FALLBACK_MODEL);
        vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(CONTEXT_WINDOW));
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          plugins: [ticketsPlugin],
        });
        const refusal = {
          text: "I can't help with that.",
          refusal: true as const,
        };
        const call = (name: string, args: Record<string, unknown> = {}) => ({
          text: "",
          toolCalls: [{ name, arguments: args }],
        });
        fixture.model.reply(
          // A refusal that the fallback model answers.
          refusal,
          "PLAN-READY",
          // A refusal on both models, which fails the Turn.
          refusal,
          refusal,
          // An ask that the model answers with nothing, so the Turn goes on.
          call("tickets_file"),
          " ",
          "FILE-TICKET?",
          { text: historyToCompact },
          // The new engine's Turn compacts, then searches the history.
          "<summary>SUMMARY-OF-LAUNCH</summary>",
          call("executeTool", {
            tool_name: "searchConversationEvents",
            arguments: { query: "PLAN-READY" },
          }),
          "ALL-DONE",
        );
        const conversationId = await fixture.webMessage({ text: "PLAN-ASK" });
        await fixture.drain();
        for (const text of ["RETRY-ASK", "TICKET-ASK", "LOG-ASK"]) {
          await fixture.webMessage({ text, conversationId });
          await fixture.drain();
        }

        fixture.flipEngine();
        await fixture.webMessage({ text: "SUM-ASK", conversationId });
        await fixture.drain();

        const events = await fixture.events(conversationId);
        expect(
          events
            .filter((event) => event.type === "turn_step_fact")
            .map((event) => event.payload["kind"]),
        ).toEqual(
          engine === "core"
            ? [
                "refusal_fallback",
                "failed_reply",
                "failed_reply_error",
                "continuation",
              ]
            : [],
        );
        expect(
          events.filter((event) => event.type === "compaction"),
        ).toHaveLength(1);
        const prompts = fixture.model.agentPrompts();
        const summary = messageTexts(prompts.at(-3)!).join("\n");
        for (const text of ["PLAN-ASK", "PLAN-READY", "FILE-TICKET?"]) {
          expect(summary).toContain(text);
        }
        // The search result reads the fallback model's answer.
        expect(JSON.stringify(prompts.at(-1)!.messages)).toContain(
          '\\"excerpt\\":\\"PLAN-READY',
        );
        const path = `/api/conversations/${encodeURIComponent(conversationId)}`;
        const page = conversationEventPageSchema.parse(
          await (
            await fixture.webRequest(`${path}/events?event=0&limit=100`, {
              method: "GET",
            })
          ).json(),
        );
        expect(
          page.events.flatMap(({ data }) =>
            data.type === "message"
              ? [[data.role, data.text?.split("\n")[0]]]
              : [],
          ),
        ).toEqual([
          ["user", "PLAN-ASK"],
          ["assistant", "PLAN-READY"],
          ["user", "RETRY-ASK"],
          ["assistant", "I can't help with that."],
          ["user", "TICKET-ASK"],
          ["assistant", "FILE-TICKET?"],
          ["user", "LOG-ASK"],
          ["assistant", LOG_LINE.split("\n")[0]],
          ["user", "SUM-ASK"],
          ["assistant", "ALL-DONE"],
        ]);
      });
    });
  },
);
