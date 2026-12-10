// What a Turn's Sandbox gets from where and when the Turn runs, on each
// engine: a new session for a Turn that starts on an old one, the channel's
// configuration in jr-rpc, and image support of the model that answers.
import { describe, expect, it, vi } from "vitest";
import {
  TEXT_ONLY_MODEL,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const NOTES = "/vercel/sandbox/notes.txt";

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

/** The first tool result in the prompt's last message. */
function toolResult(prompt: AgentPrompt | undefined) {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

describe.each(ENGINES)(
  "sandbox run options on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:sandbox-old-session-replaced", () => {
      it("starts a new session with the same files for a Turn that starts on a 21 h old one", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          call("writeFile", { path: NOTES, content: "kept\n" }),
          "Wrote it.",
          call("readFile", { path: NOTES }),
          "Read it.",
        );

        await fixture.mention({ text: "Write the notes.", ts: THREAD_TS });
        await fixture.drain();
        await fixture.advanceTime(21 * 60 * 60);
        await fixture.mention({
          text: "Read the notes.",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.sandbox.stopped()).toBe(1);
        expect(fixture.sandbox.created()).toBe(1);
        expect(toolResult(fixture.model.agentPrompts().at(-1))).toEqual({
          content: expect.stringContaining('"content":"kept\\n"'),
          isError: false,
        });
      });
    });

    describe("tools-guardian:jr-rpc-config-reads-channel", () => {
      it("reads the channel's configuration with jr-rpc config get", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          call("executeTool", {
            tool_name: "setConfiguration",
            arguments: { key: "github.repo", value: "getsentry/junior" },
          }),
          "Set it.",
          call("bash", { command: "jr-rpc config get github.repo" }),
          "Read it.",
        );

        await fixture.mention({ text: "Set the repo.", ts: THREAD_TS });
        await fixture.drain();
        await fixture.mention({
          text: "Which repo?",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const result = toolResult(fixture.model.agentPrompts().at(-1));
        expect(result?.isError).toBe(false);
        const { stdout } = JSON.parse(result!.content) as { stdout: string };
        expect(JSON.parse(stdout)).toMatchObject({
          ok: true,
          key: "github.repo",
          scope: "location",
          value: "getsentry/junior",
        });
      });
    });

    describe("tools-guardian:view-image-after-refusal-fallback", () => {
      it("refuses viewImage when the refusal fallback model reads no images", async () => {
        vi.stubEnv("AI_REFUSAL_FALLBACK_MODEL", TEXT_ONLY_MODEL);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          { text: "I can't help with that.", refusal: true },
          call("viewImage", { path: "/vercel/sandbox/chart.png" }),
          "Done.",
        );

        await fixture.mention({ text: "Look at the chart.", ts: THREAD_TS });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts.map(({ model }) => model)).toEqual([
          expect.any(String),
          TEXT_ONLY_MODEL,
          TEXT_ONLY_MODEL,
        ]);
        expect(toolResult(prompts.at(-1))).toEqual({
          content:
            "viewImage is unavailable because the current model does not support image inputs. No change to the call can fix this in this Turn.",
          isError: true,
        });
      });
    });
  },
);
