import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { toolResults } from "../../fixtures/agent-teams";
import type { AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const DONE = "Logged.";
const LOG = "/vercel/sandbox/runs.log";
const WORKER_LEASE_GONE_SECONDS = 601;

const APPEND: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "bash",
      id: "toolu_append",
      arguments: { command: `echo run >> ${LOG}` },
    },
  ],
};

const INTERRUPTED =
  "This call was interrupted before its result was saved, so it may have run. Check its effect before you call it again.";

const AFTER_LOST_ATTEMPT: Record<
  Engine,
  { steps: Array<AgentStep | string>; secondResults: string[]; log: string }
> = {
  main: { steps: [APPEND, APPEND, DONE], secondResults: [], log: "run\nrun\n" },
  core: { steps: [APPEND, DONE], secondResults: [INTERRUPTED], log: "run\n" },
};

describe.each(ENGINES)("tool replay on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:replay-never-skips-side-effects", () => {
    it("runs bash again on main, and on core tells the model that it may have run", async () => {
      let fixture!: Awaited<ReturnType<typeof createEngineFixture>>;
      let lost = false;
      const crash = defineJuniorPlugin({
        manifest: {
          name: "crash",
          displayName: "Crash",
          description: "Kills the worker after the first bash command",
        },
        hooks: {
          afterToolExecute: async ({ tool }) => {
            if (tool.name !== "bash" || lost) return;
            lost = true;
            await fixture.loseWorker();
          },
        },
      });
      fixture = await createEngineFixture({ engine, plugins: [crash] });
      const expected = AFTER_LOST_ATTEMPT[engine];
      fixture.model.reply(...expected.steps);

      await fixture.mention({ text: "Log a run.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      expect(lost).toBe(true);
      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(expected.steps.length);
      expect(toolResults(prompts[1])).toEqual(expected.secondResults);
      expect(String(await fixture.sandbox.readFile(LOG))).toBe(expected.log);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
    });
  });
});
