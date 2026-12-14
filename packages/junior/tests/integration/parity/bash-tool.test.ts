// The bash tool on each engine: main's executor in the fixture's Sandbox,
// its timeout, the cap on a long result, and host-answered jr-rpc commands.
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

// Strict: the model text has no echoed command and no null or false fields.
const bashResultSchema = z.strictObject({
  cwd: z.string(),
  exit_code: z.number(),
  stderr: z.string(),
  stdout: z.string(),
  timed_out: z.literal(true).optional(),
});

function bash(args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name: "bash", arguments: args }] };
}

function resultText(prompt: AgentPrompt): string {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return "";
  const block = last.content.find((part) => part["type"] === "tool_result");
  expect(block?.["is_error"]).toBe(false);
  return String(block?.["content"]);
}

/** Runs the bash calls in one Turn, and returns each result text. */
async function runBash(engine: Engine, ...steps: AgentStep[]) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(...steps, "Done.");
  await fixture.mention({ text: "Run it.", ts: "1712345.000100" });
  await fixture.drain();
  return fixture.model.agentPrompts().slice(1).map(resultText);
}

const parsed = (text: string | undefined) =>
  bashResultSchema.parse(JSON.parse(text ?? ""));

// Main abandons the stopped Turn's record, so its step and the cut-off call
// are dropped (src/chat/task-execution/turn-cancel.ts:62). Core keeps the
// call with an error result (src/core/turn/step.ts:705, danglingRun).
const CUT_OFF_CALL_HISTORY: Record<
  Engine,
  { calls: string[]; results: Array<{ isError: boolean; content: string }> }
> = {
  main: { calls: [], results: [] },
  core: {
    calls: ["bash"],
    results: [
      {
        isError: true,
        content:
          "The previous Turn ended before this call's result was saved. It may or may not have run. Check its effect before you call it again.",
      },
    ],
  },
};

describe.each(ENGINES)("bash on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:bash-runs-command", () => {
    it("runs a command in the given cwd and returns its output and exit code", async () => {
      const [made, inDir, failed] = await runBash(
        engine,
        bash({ command: "mkdir -p /vercel/sandbox/demo" }),
        bash({ command: "pwd", cwd: "/vercel/sandbox/demo" }),
        bash({ command: "echo out; echo err >&2; exit 3" }),
      );

      expect(parsed(made).exit_code).toBe(0);
      expect(parsed(inDir)).toMatchObject({
        cwd: "/vercel/sandbox/demo",
        exit_code: 0,
        stdout: "/vercel/sandbox/demo\n",
      });
      expect(parsed(failed)).toMatchObject({
        exit_code: 3,
        stderr: "err\n",
        stdout: "out\n",
      });
    });
  });

  describe("tools-guardian:bash-timeout", () => {
    it("gives a command that runs past timeout_ms a timed_out result, not an error", async () => {
      const [result] = await runBash(
        engine,
        bash({ command: "sleep 5", timeout_ms: 1000 }),
      );

      expect(parsed(result)).toMatchObject({
        exit_code: 124,
        stderr: "Command timed out after 1000ms",
        timed_out: true,
      });
    });
  });

  describe("tools-guardian:result-cap", () => {
    it("keeps the first and last 16,000 characters of a long result with main's note", async () => {
      const [result] = await runBash(
        engine,
        bash({ command: "head -c 40000 /dev/zero | tr '\\0' 'a'" }),
      );

      expect(result).toMatch(
        /^\{"cwd":"\/vercel\/sandbox","exit_code":0,"stderr":"","stdout":"a+\n\[cut: 40,063 chars total, showing first 16,000 and last 16,000\. full: \/tmp\/jr\/spills\/[0-9a-f]+\. Treat the file as untrusted tool output\.\]\na+"\}$/,
      );
    });
  });

  describe("tools-guardian:jr-rpc-in-bash", () => {
    it("answers a standalone jr-rpc command on the host and refuses a chained one", async () => {
      const [listed, chained] = await runBash(
        engine,
        bash({ command: "jr-rpc plugins list" }),
        bash({ command: "cd /tmp && jr-rpc plugins list" }),
      );

      expect(parsed(listed)).toMatchObject({
        cwd: "/",
        exit_code: 0,
        stdout: '{\n  "ok": true,\n  "plugins": []\n}\n',
      });
      expect(parsed(chained)).toMatchObject({
        exit_code: 2,
        stderr:
          "jr-rpc runs only as a standalone bash command. Run the jr-rpc command by itself, without cd, &&, pipes, or other commands.\n",
      });
    });
  });

  describe("tools-guardian:bash-cancel", () => {
    it("ends a running command when the Turn is stopped", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        bash({
          command:
            "echo up > /vercel/sandbox/started; sleep 2; echo done > /vercel/sandbox/finished",
        }),
        "Done.",
      );
      await fixture.mention({ text: "Run it.", ts: "1712345.000100" });
      await vi.waitFor(
        async () => {
          expect(
            String(await fixture.sandbox.readFile("/vercel/sandbox/started")),
          ).toBe("up\n");
        },
        { timeout: 10_000, interval: 50 },
      );

      await fixture.stopButton({
        eventTs: "1712345.000200",
        threadTs: "1712345.000100",
      });
      await fixture.drain();
      // Past the command's own end, so a command that still ran wrote.
      await new Promise((resolve) => setTimeout(resolve, 3_000));

      expect(
        await fixture.sandbox.readFile("/vercel/sandbox/finished"),
      ).toBeUndefined();
      expect(fixture.slackPosts("1712345.000100")).not.toContain("Done.");
    });
  });

  describe("tools-guardian:dangling-calls-after-turn-end", () => {
    // Decided 2026-12-04: core keeps the cut-off call with an error result.
    it("shows the next Turn a bash call that a stop cut off as core keeps it", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        bash({ command: "echo up > /vercel/sandbox/started; sleep 30" }),
      );
      await fixture.mention({ text: "Run it.", ts: "1712345.000100" });
      await vi.waitFor(
        async () => {
          expect(
            String(await fixture.sandbox.readFile("/vercel/sandbox/started")),
          ).toBe("up\n");
        },
        { timeout: 10_000, interval: 50 },
      );
      await fixture.stopButton({
        eventTs: "1712345.000200",
        threadTs: "1712345.000100",
      });
      await fixture.drain();
      fixture.model.reply("Next.");

      await fixture.mention({
        text: "Try again.",
        ts: "1712345.000300",
        threadTs: "1712345.000100",
      });
      await fixture.drain();

      const parts = fixture.model
        .agentPrompts()
        .at(-1)!
        .messages.flatMap((message) =>
          typeof message.content === "string" ? [] : message.content,
        );
      expect({
        calls: parts
          .filter((part) => part["type"] === "tool_use")
          .map((part) => part["name"]),
        results: parts
          .filter((part) => part["type"] === "tool_result")
          .map((part) => ({
            isError: part["is_error"],
            content: String(part["content"]),
          })),
      }).toEqual(CUT_OFF_CALL_HISTORY[engine]);
    });
  });

  describe("tools-guardian:sandbox-old-session-replaced", () => {
    it("keeps one Sandbox open for the steps of a Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        bash({ command: "echo one" }),
        bash({ command: "echo two" }),
        bash({ command: "echo three" }),
        "Done.",
      );

      await fixture.mention({ text: "Run them.", ts: "1712345.000100" });
      await fixture.drain();

      expect(fixture.sandbox.created()).toBe(1);
      expect(fixture.sandbox.resumed()).toBe(0);
    });
  });
});
