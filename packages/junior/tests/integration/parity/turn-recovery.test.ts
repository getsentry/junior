// How a Turn recovers on each engine: input that lost its wake still gets a
// Turn from the heartbeat, new input does not give failing work more tries,
// tool work saved before a lost worker does not run again, a step that
// throws gets main's five tries, and a tool call that the time limit cut
// off is known to the continued Turn.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  heldReply,
  LOST_WORKER,
  messageTexts,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const OTHER_TS = "1712345.000500";
const REPLY = "The deploy finished.";
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;
// Past main's 60 s wake window and core's 5 min sweep window.
const STRANDED_SECONDS = 301;
// A slice's time limit that slow work on a busy runner stays inside, so it
// passes only when the test moves the timers.
const TURN_TIMEOUT_MS = 60_000;

/** A plugin whose `bump` tool counts its runs. */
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

/** A plugin whose tools hook throws `failures` times, then lists none. */
function throwingToolsPlugin(state: { failures: number; calls: number }) {
  return defineJuniorPlugin({
    manifest: {
      name: "broken",
      displayName: "Broken",
      description: "Fails to list its tools",
    },
    hooks: {
      tools: () => {
        state.calls += 1;
        if (state.failures > 0) {
          state.failures -= 1;
          throw new Error("broken tools hook");
        }
        return {};
      },
    },
  });
}

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const failed = async (fixture: Fixture, threadTs: string) =>
  (await fixture.events(fixture.conversationId(threadTs))).some(
    (event) => event.type === "turn_failed",
  );

describe.each(ENGINES)("Turn recovery on %s", { timeout: 90_000 }, (engine) => {
  describe("turn-lifecycle:heartbeat-requeues-stranded-input", () => {
    it("runs a mention whose wake send failed once the heartbeat finds it", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      fixture.failNextWake();
      // The message is saved, so the webhook asks Slack to retry.
      await expect(
        fixture.mention({ text: "is the deploy done?", ts: THREAD_TS }),
      ).rejects.toThrow(/returned 503/);
      await fixture.drain();
      const before = fixture.model.agentRequests();

      await fixture.advanceTime(STRANDED_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      expect(before).toBe(0);
      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("turn-lifecycle:retries-not-reset-by-input", () => {
    it("fails work whose workers keep dying after as many tries when a person adds input", async () => {
      const fixture = await createEngineFixture({ engine });
      // Each thread's requests die, so each Turn fails after its tries.
      fixture.model.replyIn("BASE-ASK", ...Array(12).fill(LOST_WORKER));
      fixture.model.replyIn("INPUT-ASK", ...Array(12).fill(LOST_WORKER));
      await fixture.mention({ text: "BASE-ASK", ts: OTHER_TS });
      await fixture.mention({ text: "INPUT-ASK", ts: THREAD_TS });
      await fixture.drain();

      // The lease ends that each dead worker held, until each Turn failed.
      const cyclesToFailure: Record<string, number> = {};
      for (let cycle = 1; cycle <= 8; cycle++) {
        if (cycle === 2) {
          // The person adds input after a retry's worker died too.
          await fixture.mention({
            text: "NEW-INPUT",
            ts: "1712345.000200",
            threadTs: THREAD_TS,
          });
          await fixture.drain();
        }
        await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();
        for (const threadTs of [OTHER_TS, THREAD_TS]) {
          if (!cyclesToFailure[threadTs] && (await failed(fixture, threadTs))) {
            cyclesToFailure[threadTs] = cycle;
          }
        }
      }

      expect(cyclesToFailure[OTHER_TS]).toBeGreaterThan(0);
      expect(cyclesToFailure[THREAD_TS]).toBe(cyclesToFailure[OTHER_TS]);
    });
  });

  describe("turn-lifecycle:thrown-step-tries", () => {
    it("answers when a step throws on its first four tries", async () => {
      const tools = { failures: 4, calls: 0 };
      const fixture = await createEngineFixture({
        engine,
        plugins: [throwingToolsPlugin(tools)],
      });
      fixture.model.reply(REPLY);

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(tools.calls).toBe(5);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      expect(await failed(fixture, THREAD_TS)).toBe(false);
    });

    it("fails a step after five tries that throw", async () => {
      const tools = { failures: Infinity, calls: 0 };
      const fixture = await createEngineFixture({
        engine,
        plugins: [throwingToolsPlugin(tools)],
      });
      fixture.model.reply(REPLY);

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(tools.calls).toBe(5);
      expect(await failed(fixture, THREAD_TS)).toBe(true);
    });
  });

  describe("turn-lifecycle:saved-tool-work-not-rerun", () => {
    it("does not run a finished tool call again when a new worker resumes the Turn", async () => {
      const counter = counterPlugin();
      const fixture = await createEngineFixture({
        engine,
        plugins: [counter.plugin],
      });
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "counter_bump", arguments: {} }] },
        LOST_WORKER,
        REPLY,
      );
      await fixture.mention({ text: "count once", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      expect(counter.runs.count).toBe(1);
      const resumed = fixture.model.agentPrompts().at(-1)!;
      expect(
        JSON.stringify(resumed.messages).match(/\\"count\\":1/g),
      ).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("turn-lifecycle:tool-cut-at-deadline", () => {
    it("continues with the cut-off call's timed-out result and the message sent meanwhile", async () => {
      const fixture = await createEngineFixture({
        engine,
        limits: { turnTimeoutMs: TURN_TIMEOUT_MS },
      });
      // Each engine ends a slice at its time limit with a timer. Fake timers
      // still run in real time, and only the test jumps them to the limit.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      const call = heldReply({
        text: "",
        toolCalls: [
          {
            name: "bash",
            arguments: {
              command: "echo up > /vercel/sandbox/started; sleep 30",
            },
            id: "toolu_cut",
          },
        ],
      });
      fixture.model.reply(call, REPLY);
      await fixture.mention({ text: "run the slow job", ts: THREAD_TS });
      await call.requested;
      // The person writes while the Turn runs the step that makes the call.
      await fixture.mention({
        text: "MEANWHILE-NOTE",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      call.release();
      await vi.waitFor(
        async () => {
          expect(
            String(await fixture.sandbox.readFile("/vercel/sandbox/started")),
          ).toBe("up\n");
        },
        { timeout: 10_000, interval: 50 },
      );
      // The time limit passes while the call runs.
      vi.advanceTimersByTime(TURN_TIMEOUT_MS);
      await fixture.drain();

      const [first] = fixture.model.agentPrompts();
      expect(messageTexts(first!).join("\n")).not.toContain("MEANWHILE-NOTE");
      const continued = fixture.model.agentPrompts().at(-1)!;
      const blocks = continued.messages.flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      );
      expect(blocks).toContainEqual(
        expect.objectContaining({ type: "tool_use", id: "toolu_cut" }),
      );
      const result = blocks.find(
        (block) =>
          block["type"] === "tool_result" &&
          block["tool_use_id"] === "toolu_cut",
      );
      expect(JSON.stringify(result)).toContain('\\"timed_out\\":true');
      expect(messageTexts(continued).join("\n")).toContain("MEANWHILE-NOTE");
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });
});
