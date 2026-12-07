import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { CODE_MODE_SCRIPT_TIMEOUT_MS } from "@/chat/codemode/bridge";
import { TOOL_RESULT_MAX_CHARS } from "@/chat/tool-support/result-cap";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";

// How a script's nested calls run on both engines: in parallel, reviewed
// as one batch, cut off at the script deadline or a stop, and with full
// results.

const THREAD_TS = "1712345.000100";
const STOP_TS = "1712345.000200";
const NEXT_TS = "1712345.000300";
const DONE = "All set.";
const BIG_TEXT = "x".repeat(TOOL_RESULT_MAX_CHARS + 5_000);
const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * Plugin tools that a script calls. `lookup` writes, so Guardian reviews
 * it, and each call waits until `parallel` calls run. `wait` runs until its
 * call aborts, and `stuck` ignores the abort.
 */
function scriptPlugin({
  parallel = 0,
  reviews = [],
}: {
  parallel?: number;
  reviews?: readonly unknown[];
} = {}) {
  const allStarted = deferred();
  const waiting = { entered: 0, aborted: 0, stuck: deferred() };
  let started = 0;
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "scripted",
      displayName: "Scripted",
      description: "Code Mode test tools",
    },
    hooks: {
      tools: () => ({
        lookup: definePluginTool({
          exposure: "direct",
          annotations: { ...READ_ONLY, readOnlyHint: false },
          outputSchema: pluginToolOutputSchema,
          description: "Look up one customer.",
          inputSchema: z.object({ id: z.string() }),
          execute: async (input) => {
            const reviewedBefore = reviews.length;
            started += 1;
            if (started === parallel) allStarted.resolve();
            // Calls that run one at a time never all start.
            const overlapped = await Promise.race([
              allStarted.promise.then(() => true),
              new Promise<boolean>((resolve) => {
                setTimeout(() => resolve(false), 2_000);
              }),
            ]);
            return { id: input.id, overlapped, reviewedBefore };
          },
        }),
        big: definePluginTool({
          exposure: "direct",
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Read a large record.",
          inputSchema: z.object({}),
          execute: () => ({ text: BIG_TEXT }),
        }),
        wait: definePluginTool({
          exposure: "direct",
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Wait for a slow record.",
          inputSchema: z.object({}),
          execute: async (_input, { signal }) => {
            waiting.entered += 1;
            return await new Promise<never>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                waiting.aborted += 1;
                reject(signal.reason);
              });
            });
          },
        }),
        stuck: definePluginTool({
          exposure: "direct",
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Read a record from a service that hangs.",
          inputSchema: z.object({}),
          execute: async () => {
            waiting.entered += 1;
            // It never settles, and it ignores the abort.
            return await new Promise<never>(() => undefined);
          },
        }),
      }),
    },
  });
  return { plugin, waiting };
}

const codemode = (code: string) => ({
  text: "",
  toolCalls: [{ name: "codemode", arguments: { code } }],
});

/** The text of the last tool result that the model got. */
function lastToolResult(prompt: AgentPrompt | undefined): string {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return "";
  const results = last.content.flatMap((block) =>
    block["type"] === "tool_result" && typeof block["content"] === "string"
      ? [block["content"]]
      : [],
  );
  return results.at(-1) ?? "";
}

describe.each(ENGINES)(
  "Code Mode calls on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:codemode-parallel-and-batch-review", () => {
      it("reviews the calls that a script starts before it awaits as one batch, and runs them at the same time", async () => {
        const reviews = mockGuardianModel(["allow", "allow", "allow"]);
        const { plugin } = scriptPlugin({ parallel: 3, reviews });
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply(
          codemode(
            'return await Promise.all(["a", "b", "c"].map((id) => tools.scripted_lookup({ id })));',
          ),
          DONE,
        );
        await fixture.mention({ text: "Look them up.", ts: THREAD_TS });
        await fixture.drain();

        const result = lastToolResult(fixture.model.agentPrompts()[1]);
        expect(result).toContain("Script completed.");
        // Each call ran after all three reviews and while the others ran.
        expect(result).toContain(
          JSON.stringify(
            ["a", "b", "c"].map((id) => ({
              id,
              overlapped: true,
              reviewedBefore: 3,
            })),
          ),
        );
        expect(reviews.map((review) => review.action["input"])).toEqual([
          { id: "a" },
          { id: "b" },
          { id: "c" },
        ]);
        expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
      });
    });

    describe("tools-guardian:codemode-deadline-and-abort", () => {
      it("ends a script at its deadline and reports the call it cut off", async () => {
        const { plugin, waiting } = scriptPlugin();
        // The deadline timer runs on a test clock that also moves in real time.
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout"],
          shouldAdvanceTime: true,
        });
        onTestFinished(() => {
          vi.useRealTimers();
        });
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply(
          codemode('await tools.scripted_wait({}); return "waited";'),
          DONE,
        );
        await fixture.mention({ text: "Wait for it.", ts: THREAD_TS });
        await vi.waitFor(() => expect(waiting.entered).toBe(1), {
          timeout: 10_000,
          interval: 20,
        });
        vi.advanceTimersByTime(CODE_MODE_SCRIPT_TIMEOUT_MS);
        await fixture.drain();

        const result = lastToolResult(fixture.model.agentPrompts()[1]);
        expect(result).toContain(
          `Execution timed out after ${CODE_MODE_SCRIPT_TIMEOUT_MS} ms`,
        );
        expect(result).toContain(
          "1. scripted_wait: interrupted, outcome unknown",
        );
        expect(waiting.aborted).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
      });

      it("settles a stopped script's calls and does not wait for a call that ignores the stop", async () => {
        const { plugin, waiting } = scriptPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply(
          codemode(
            "await Promise.all([tools.scripted_wait({}), tools.scripted_wait({}), tools.scripted_stuck({})]);",
          ),
        );
        await fixture.mention({ text: "Wait for them.", ts: THREAD_TS });
        await vi.waitFor(() => expect(waiting.entered).toBe(3), {
          timeout: 10_000,
          interval: 20,
        });

        await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
        await fixture.drain();
        expect(waiting.aborted).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Stopped."]);

        // The stuck call holds nothing: the next Turn runs and replies.
        fixture.model.reply("Next.");
        await fixture.mention({
          text: "Anything else?",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Stopped.", "Next."]);
      });
    });

    describe("tools-guardian:result-cap-scripts-full", () => {
      it("gives a script the full result and cuts only the codemode output that the model reads", async () => {
        const { plugin } = scriptPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply(
          codemode(
            'const record = await tools.scripted_big({}); text("y".repeat(40000)); return record.text.length;',
          ),
          DONE,
        );
        await fixture.mention({ text: "Read the record.", ts: THREAD_TS });
        await fixture.drain();

        const result = lastToolResult(fixture.model.agentPrompts()[1]);
        const saved = /\[cut: [^\]]*full: (\S+)\. /.exec(result)?.[1];
        expect(saved).toBeDefined();
        expect(result.length).toBeLessThan(TOOL_RESULT_MAX_CHARS + 1_000);
        const full = String(await fixture.sandbox.readFile(saved!));
        expect(full).toContain(`Output:\n${"y".repeat(40_000)}\n`);
        expect(full.endsWith(`Return value:\n${BIG_TEXT.length}`)).toBe(true);
        expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
      });
    });
  },
);
