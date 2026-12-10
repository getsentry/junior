// A tool call that the Turn's time limit preempts: the model learns that it
// timed out, with an unknown outcome, not that it failed, and a tool that
// ignores the abort does not hold the Turn.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const REPLY = "The job outcome is unknown.";
const FAILURE = "transport closed";

const jobTool = (
  description: string,
  execute: (signal: AbortSignal | undefined) => Promise<never>,
) =>
  definePluginTool({
    exposure: "direct",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    outputSchema: pluginToolOutputSchema,
    description,
    inputSchema: z.object({}),
    execute: (_input, { signal }) => execute(signal),
  });

// `fails` fails once the abort comes. `stuck` never ends, abort or not.
const jobsPlugin = defineJuniorPlugin({
  manifest: { name: "jobs", displayName: "Jobs", description: "Jobs" },
  hooks: {
    tools: () => ({
      fails: jobTool(
        "Run a job that fails when it is aborted.",
        (signal) =>
          new Promise<never>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error(FAILURE)));
          }),
      ),
      stuck: jobTool(
        "Run a job that ignores aborts.",
        () => new Promise<never>(() => {}),
      ),
    }),
  },
});

/** The tool result blocks of the prompt's last message. */
function toolResultBlocks(prompt: AgentPrompt | undefined) {
  const content = prompt?.messages.at(-1)?.content;
  return Array.isArray(content)
    ? content.filter((block) => block["type"] === "tool_result")
    : [];
}

describe.each(ENGINES)(
  "preempted tool calls on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:preempted-unknown-outcome", () => {
      it.each(["jobs_fails", "jobs_stuck"])(
        "gives %s a timed-out result, not an error, and the Turn goes on",
        async (tool) => {
          const fixture = await createEngineFixture({
            engine,
            limits: { turnTimeoutMs: 1_000 },
            plugins: [jobsPlugin],
          });
          fixture.model.reply(
            { text: "", toolCalls: [{ name: tool, arguments: {} }] },
            REPLY,
          );

          await fixture.mention({ text: "run the job", ts: THREAD_TS });
          await fixture.drain();

          const [result] = toolResultBlocks(fixture.model.agentPrompts()[1]);
          expect(result).toMatchObject({ is_error: false });
          expect(String(result?.["content"])).toContain('"timed_out":true');
          expect(String(result?.["content"])).not.toContain(FAILURE);
          expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        },
      );
    });
  },
);
