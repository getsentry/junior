import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const REPLY = "Here is the deploy status.";
const STEER = "actually check the other service";
const TIMEOUT = { status: 408, message: "Request timed out" };

/** A plugin whose sequential `bump` tool counts its runs. */
function counterPlugin() {
  const runs = { count: 0 };
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "counter",
      displayName: "Counter",
      description: "Counts",
    },
    hooks: {
      tools: () => ({
        bump: definePluginTool({
          exposure: "direct",
          executionMode: "sequential",
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: true,
          },
          outputSchema: pluginToolOutputSchema,
          description: "Count a run.",
          inputSchema: z.object({}),
          execute: () => {
            runs.count += 1;
            return { count: runs.count };
          },
        }),
      }),
    },
  });
  return { plugin, runs };
}

/** A plugin whose `slow` tool runs until the abort, then throws. */
const slowPlugin = defineJuniorPlugin({
  manifest: { name: "slowpoke", displayName: "Slow", description: "Slow" },
  hooks: {
    tools: () => ({
      slow: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "Run a slow job.",
        inputSchema: z.object({}),
        execute: (_input, { signal }) =>
          new Promise<never>((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("slow job aborted")),
            );
          }),
      }),
    }),
  },
});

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

      it("stops after three retries of a model request that keeps timing out", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          ...Array(6).fill({ text: "", error: TIMEOUT }),
          REPLY,
        );

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        // Main waits out its 2 s, 4 s, and 8 s backoffs in the run.
        await vi.waitFor(() => expect(fixture.model.agentRequests()).toBe(4), {
          timeout: 30_000,
        });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(4);
        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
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
        const texts = messageTexts(fixture.model.agentPrompts()[1]!);
        // As main, the steered mention follows the step's tool result with
        // no Turn context of its own and no author name.
        expect(
          texts.filter((text) => text.includes("<runtime-turn-context>")),
        ).toHaveLength(1);
        expect(texts.at(-1)).toMatch(
          /^<current-instruction author_id="U0TEST" slack_ts="[\d.]+">\n/,
        );
        expect(texts.at(-1)).toContain(STEER);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Checked the other service instead.",
        ]);
      });

      it("starts the Turn's prompt for its first input when the author's mention joins before the prompt", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          "Looking at the deploy.",
          "Checked the other service.",
        );
        // The Turn's first step reads the thread's Slack history before its
        // prompt, and the steering mention joins the Turn meanwhile.
        let fetched!: () => void;
        const historyRead = new Promise<void>((resolve) => {
          fetched = resolve;
        });
        let releaseHistory!: () => void;
        const historyHeld = new Promise<void>((resolve) => {
          releaseHistory = resolve;
        });
        mswServer.use(
          http.post(
            "https://slack.com/api/conversations.replies",
            async () => {
              fetched();
              await historyHeld;
              // Falls through to the fixture's thread history.
              return undefined;
            },
            { once: true },
          ),
        );

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await historyRead;
        await fixture.mention({
          text: STEER,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        releaseHistory();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        const [first, next] = fixture.model.agentPrompts().map(messageTexts);
        // The first step starts the prompt: its Turn context and the
        // author's name, which a steered input has not.
        expect(
          first!.filter((text) => text.includes("<runtime-turn-context>")),
        ).toHaveLength(1);
        expect(first!.at(-1)).toMatch(
          /^<current-instruction author_id="U0TEST" author_name="Test User" slack_ts="[\d.]+">\ncheck the deploy\n/,
        );
        expect(next!.at(-1)).toContain(STEER);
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

    describe("model-prompt:person-words-in-current-instruction", () => {
      it("names the author of a steering message that arrives in a step the time limit cuts off", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_500 },
        });
        // The first request outlives the time limit, so the step runs again.
        const step = heldReply(REPLY);
        fixture.model.reply(step, REPLY);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.mention({
          text: STEER,
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        // Main reads it at the start of its next slice, with the author's
        // profile, not as a steering message.
        expect(messageTexts(fixture.model.agentPrompts()[1]!).at(-1)).toMatch(
          new RegExp(
            `^<current-instruction author_id="U0TEST" author_name="Test User" slack_ts="[\\d.]+">\\n${STEER}\\n`,
          ),
        );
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

    describe("turn-lifecycle:timed-out-tool-target", () => {
      it("names the tool in main's timed-out result for a plugin call that throws after the time limit", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_000 },
          plugins: [slowPlugin],
        });
        fixture.model.reply(
          { text: "", toolCalls: [{ name: "slowpoke_slow", arguments: {} }] },
          REPLY,
        );

        await fixture.mention({ text: "run the slow job", ts: THREAD_TS });
        await fixture.drain();

        const prompt = JSON.stringify(
          fixture.model.agentPrompts()[1]!.messages,
        );
        expect(prompt).toContain('\\"timed_out\\":true');
        // Main sees the call throw after the abort and names its target.
        // Core stops waiting at the deadline, so it has no target.
        expect(prompt.includes('\\"target\\":\\"slowpoke_slow\\"')).toBe(
          engine === "main",
        );
        expect(prompt.includes('\\"target\\"')).toBe(engine === "main");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });
    });

    describe("turn-lifecycle:turn-continues-past-time-limit", () => {
      it("gives the model a timed-out result for a tool that the time limit stopped", async () => {
        const fixture = await createEngineFixture({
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
      });

      it("gives a later call of a sequential batch no result when the time limit stops the call before it", async () => {
        const counter = counterPlugin();
        const fixture = await createEngineFixture({
          engine,
          limits: { turnTimeoutMs: 1_000 },
          plugins: [counter.plugin],
        });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              { name: "bash", arguments: { command: "sleep 30" } },
              { name: "counter_bump", arguments: {} },
            ],
          },
          REPLY,
        );

        await fixture.mention({ text: "run the slow job", ts: THREAD_TS });
        await fixture.drain();

        expect(counter.runs.count).toBe(0);
        const prompt = JSON.stringify(
          fixture.model.agentPrompts()[1]!.messages,
        );
        expect(prompt).toContain('\\"timed_out\\":true');
        expect(prompt).toContain("No result provided");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });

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
        const requests = engine === "main" ? 1 : 5;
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
      it("gives the model the AGENTS.md that a step checked out", async () => {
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
      });
    });
  },
);
