// A chain of timer Turns that set the next timer and leave no Message that a
// reader would notice backs off, and stops at its limit, on each engine. A
// visible reply or a person's message starts a new chain.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { toolResults } from "../../fixtures/agent-teams";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000700";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const setTimer = call("watchTimer", {
  after_ms: MINUTE_MS,
  intent: "Check the deploy.",
});
const noReply = call("noReply", {});

/** The newest watchTimer result in the prompts. */
function timerResult(prompts: readonly AgentPrompt[]): string {
  const result = prompts
    .flatMap(toolResults)
    .filter(
      (text) => text.includes("fires_at") || text.includes("no timer was set"),
    )
    .at(-1);
  if (!result) throw new Error("No watchTimer result");
  return result;
}

/** A Slack thread whose person asked to watch a deploy, and its timer chain. */
async function timerChain(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  let firesAtMs = 0;
  /** The delay of the newest timer, read from its result. */
  const readTimer = () => {
    const result = timerResult(fixture.model.agentPrompts());
    const firesAt = /"fires_at":"([^"]+)"/.exec(result)?.[1];
    if (firesAt) firesAtMs = Date.parse(firesAt);
    // The clock runs during the Turn, so round to the second.
    const afterMs = firesAt
      ? Math.round((firesAtMs - Date.now()) / 1000) * 1000
      : undefined;
    return { result, afterMs };
  };
  /** The newest timer fires, and its Turn takes these model steps. */
  const wake = async (...steps: Parameters<typeof fixture.model.reply>) => {
    fixture.model.reply(...steps);
    await fixture.advanceTime(Math.ceil((firesAtMs - Date.now()) / 1000));
    await fixture.heartbeat();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
    return readTimer();
  };
  fixture.model.reply(setTimer, "Watching the deploy.");
  await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
  await fixture.drain();
  readTimer();
  /** Timer Turns that each set the next timer and call noReply. */
  const quietWakes = async (count: number) => {
    const delays: Array<number | undefined> = [];
    for (let index = 0; index < count; index += 1) {
      delays.push((await wake(setTimer, noReply)).afterMs);
    }
    return delays;
  };
  return { fixture, quietWakes, wake };
}

describe.each(ENGINES)(
  "timer backoff on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("intake:timer-quiet-wake-backoff", () => {
      it("doubles the delay from the third quiet wake, up to 4 hours, and refuses the thirteenth", async () => {
        const { quietWakes, wake } = await timerChain(engine);

        expect(await quietWakes(12)).toEqual([
          MINUTE_MS,
          MINUTE_MS,
          2 * MINUTE_MS,
          4 * MINUTE_MS,
          8 * MINUTE_MS,
          16 * MINUTE_MS,
          32 * MINUTE_MS,
          64 * MINUTE_MS,
          128 * MINUTE_MS,
          4 * HOUR_MS,
          4 * HOUR_MS,
          4 * HOUR_MS,
        ]);
        const refused = await wake(setTimer, noReply);
        expect(refused.afterMs).toBeUndefined();
        expect(refused.result).toContain(
          "The last 12 wakes of this timer chain left no reply or new message, so no timer was set.",
        );
      });

      it("starts a new chain after a visible reply", async () => {
        const { quietWakes, wake } = await timerChain(engine);
        await quietWakes(2);
        const raised = await wake(setTimer, "Still deploying.");
        expect(raised.afterMs).toBe(2 * MINUTE_MS);
        expect(raised.result).toContain(
          "The last 2 wakes of this timer chain left no reply or new message, so the delay was raised to 2 minutes.",
        );

        expect(await quietWakes(3)).toEqual([
          MINUTE_MS,
          MINUTE_MS,
          2 * MINUTE_MS,
        ]);
      });

      it("starts a new chain after a person's message", async () => {
        const { fixture, quietWakes } = await timerChain(engine);
        expect((await quietWakes(3)).at(-1)).toBe(2 * MINUTE_MS);

        fixture.model.reply(noReply);
        await fixture.mention({
          text: "any news?",
          ts: "1712345.000800",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(await quietWakes(1)).toEqual([MINUTE_MS]);
      });
    });
  },
);
