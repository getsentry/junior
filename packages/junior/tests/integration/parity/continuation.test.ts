import { describe, expect, it } from "vitest";
import {
  coreGap,
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";

const THREAD_TS = "1712345.000100";
const REPLY = "Here is the deploy status.";
const STEER = "actually check the other service";
const TIMEOUT = { status: 408, message: "Request timed out" };

const turnOutcomes = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "turn_completed")
    .map((event) => event.payload["outcome"]);

describe.each(ENGINES)(
  "Turn continuation on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:provider-retry-backoff", () => {
      it("answers after the model request times out once", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: "", error: TIMEOUT }, REPLY);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["success"]);
      });
    });

    describe("model-prompt:provider-retry-cancel", () => {
      it("starts no retry when a person stops the Turn during the backoff", async () => {
        const fixture = await createEngineFixture({ engine });
        const failure = heldReply({ text: "", error: TIMEOUT });
        fixture.model.reply(failure);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await failure.requested;
        failure.release();
        await fixture.threadMessage({
          text: "stop",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
      });
    });

    describe("turn-lifecycle:slack-same-author-steers", () => {
      it("gives the author's mention to the running Turn at its next step", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "Checked the other service instead.");

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.mention({
          text: STEER,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.filter((event) => event.type === "turn_started"),
        ).toHaveLength(1);
        expect(fixture.model.agentRequests()).toBe(2);
        expect(
          messageTexts(fixture.model.agentPrompts()[1]!).join("\n"),
        ).toContain(STEER);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Checked the other service instead.",
        ]);
      });

      it("keeps a steering message that the Turn took when it continues in a new slice", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_500 },
        });

        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        // The step after the steering outlives the time limit.
        fixture.model.reply(step, heldReply(REPLY), REPLY);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.mention({
          text: STEER,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(3);
        expect(
          messageTexts(fixture.model.agentPrompts()[2]!)
            .join("\n")
            .split(STEER),
        ).toHaveLength(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });
    });

    describe("model-prompt:provider-retry-shared-deadline", () => {
      it("stops a retried model request at the time limit that the first request started", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 3_000 },
        });
        const failure = heldReply({ text: "", error: TIMEOUT });
        const nextSlice = heldReply(REPLY);
        // The retry waits out a 2 s backoff, then outlives the time limit.
        fixture.model.reply(failure, heldReply(REPLY), nextSlice);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await failure.requested;
        const startedAtMs = Date.now();
        failure.release();
        const drained = fixture.drain();
        await Promise.race([
          nextSlice.requested,
          new Promise((resolve) => setTimeout(resolve, 10_000)),
        ]);
        const elapsedMs = Date.now() - startedAtMs;
        nextSlice.release();
        await drained;

        // Main's retry ends at the first request's time limit. Core retries
        // in a new invocation with its own time limit, so it ends 5 s or
        // more after the start.
        expect(elapsedMs >= 4_000).toBe(engine === "core");

        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });
    });

    describe("turn-lifecycle:turn-continues-past-time-limit", () => {
      it(
        "gives the model a timed-out result for a tool that the time limit stopped",
        coreGap(engine),
        async () => {
          const fixture = await createEngineFixture({
            coreGap: true,
            engine,
            limits: { turnTimeoutMs: 1_000 },
          });
          fixture.model.reply(
            {
              text: "",
              toolCalls: [{ name: "bash", arguments: { command: "sleep 30" } }],
            },
            REPLY,
          );

          await fixture.mention({ text: "run the slow job", ts: THREAD_TS });
          await fixture.drain();

          expect(fixture.model.agentRequests()).toBe(2);
          expect(
            JSON.stringify(fixture.model.agentPrompts()[1]!.messages),
          ).toContain('\\"timed_out\\":true');
          expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        },
      );

      it("continues in a new slice and posts one reply", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_000 },
        });
        // The first request outlives the time limit, so the slice stops it.
        fixture.model.reply(heldReply(REPLY), REPLY);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.filter((event) => event.type === "turn_started"),
        ).toHaveLength(1);
        expect(turnOutcomes(events)).toEqual(["success"]);
      });
    });

    describe("turn-lifecycle:slice-limit", () => {
      it("fails the Turn, with no reply, when its last slice runs out of time", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_000, maxSlicesPerTurn: 1 },
        });
        // Main fails at its slice limit. Core has no slices: the time limit
        // cuts off each try, and the Turn fails when the step has no tries
        // left (MAX_ATTEMPTS in src/turn-steps/consumer.ts).
        const requests = engine === "main" ? 1 : 4;
        fixture.model.reply(
          ...Array.from({ length: requests }, () => heldReply(REPLY)),
        );

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(requests);
        // Both post main's execution-limit note.
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          expect.stringContaining("reached its execution limit"),
        ]);
        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.find((event) => event.type === "turn_failed")?.payload,
        ).toEqual({
          turnId: expect.any(String),
          eventId: expect.any(String),
          failureCode: "agent_run_failed",
        });
      });
    });

    describe("model-prompt:agents-md-context", () => {
      it(
        "gives the model the AGENTS.md that a step checked out",
        coreGap(engine),
        async () => {
          const fixture = await createEngineFixture({ engine });
          fixture.model.reply(
            {
              text: "",
              toolCalls: [
                {
                  name: "bash",
                  arguments: {
                    command:
                      'mkdir -p repos/app/.git && echo "Use pnpm." > repos/app/AGENTS.md',
                  },
                },
              ],
            },
            REPLY,
          );

          await fixture.mention({ text: "check the repo", ts: THREAD_TS });
          await fixture.drain();

          const prompt = messageTexts(fixture.model.agentPrompts()[1]!).join(
            "\n",
          );
          expect(prompt).toContain(
            "# AGENTS.md instructions for /vercel/sandbox/repos/app",
          );
          expect(prompt).toContain("Use pnpm.");
          expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        },
      );
    });
  },
);
