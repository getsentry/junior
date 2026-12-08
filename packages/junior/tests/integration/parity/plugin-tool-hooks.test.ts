// A plugin's tools and tool hooks on each engine: main's plugin tool names
// and exposure, its disabledTools hook, and its beforeToolExecute decisions.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;
const CLOSED = "The vault is closed today.";
const DISABLED = `hooked_locked is disabled in this Turn. ${CLOSED} Do not call it again in this Turn.`;

/** A plugin whose tools record each run in `ran`. */
function hookedPlugin(ran: string[]) {
  return defineJuniorPlugin({
    manifest: {
      name: "hooked",
      displayName: "Hooked",
      description: "Hook test tools",
    },
    hooks: {
      tools: () => ({
        echo: definePluginTool({
          exposure: "direct",
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Give back the input.",
          inputSchema: z.object({ text: z.string() }),
          execute: (input) => {
            ran.push(`echo:${input.text}`);
            return { echoed: input.text };
          },
        }),
        lookup: definePluginTool({
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Look up a record.",
          inputSchema: z.object({ id: z.string() }),
          execute: (input) => {
            ran.push(`lookup:${input.id}`);
            return { id: input.id };
          },
        }),
        locked: definePluginTool({
          exposure: "direct",
          annotations: READ_ONLY,
          outputSchema: pluginToolOutputSchema,
          description: "Open the vault.",
          inputSchema: z.object({}),
          execute: () => {
            ran.push("locked");
            return { opened: true };
          },
        }),
      }),
      disabledTools: () => ({ locked: CLOSED }),
      beforeToolExecute({ decision, tool }) {
        if (tool.name !== "hooked_echo") return;
        const text = tool.input["text"];
        if (text === "deny") decision.deny("Echoing that is not allowed.");
        if (text === "redirect")
          decision.redirect("Use hooked_lookup instead.");
        if (text === "swap") decision.replaceInput({ text: "swapped" });
      },
    },
  });
}

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

interface ToolRun {
  content: unknown;
  isError: unknown;
}

function firstResult(prompt: AgentPrompt): ToolRun | undefined {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return block && { content: block["content"], isError: block["is_error"] };
}

/** Runs the calls in one Turn, and returns each result and the tool runs. */
async function runCalls(
  engine: Engine,
  ...calls: Array<ReturnType<typeof call>>
) {
  const ran: string[] = [];
  const fixture = await createEngineFixture({
    engine,
    plugins: [hookedPlugin(ran)],
  });
  fixture.model.reply(...calls, "Done.");
  await fixture.mention({ text: "Use the tools.", ts: "1712345.000100" });
  await fixture.drain();
  const prompts = fixture.model.agentPrompts();
  return {
    listed: prompts[0]!.tools.map(({ name }) => name),
    results: prompts.slice(1).map(firstResult),
    ran,
  };
}

describe.each(ENGINES)(
  "plugin tool hooks on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:before-tool-execute-deny-redirect", () => {
      it("gives the deny or redirect message and does not run the tool", async () => {
        const { results, ran } = await runCalls(
          engine,
          call("hooked_echo", { text: "deny" }),
          call("hooked_echo", { text: "redirect" }),
        );

        expect(results).toEqual([
          {
            content: [
              "This action was blocked by policy and was not executed.",
              "Do not retry it or reach the same result through a workaround or another tool.",
              "Stop and explain what was blocked and why.",
              "Reason: Echoing that is not allowed.",
            ].join("\n"),
            isError: true,
          },
          { content: "Use hooked_lookup instead.", isError: true },
        ]);
        expect(ran).toEqual([]);
      });
    });

    describe("tools-guardian:before-tool-execute-replace-input", () => {
      it("runs the tool with the input that the hook replaced", async () => {
        const { results, ran } = await runCalls(
          engine,
          call("hooked_echo", { text: "swap" }),
        );

        expect(results).toEqual([
          { content: '{"echoed":"swapped"}', isError: false },
        ]);
        expect(ran).toEqual(["echo:swapped"]);
      });
    });

    describe("tools-guardian:plugin-disabled-tools", () => {
      it("refuses a tool that the disabledTools hook names, with its reason", async () => {
        const { results, ran } = await runCalls(
          engine,
          call("hooked_locked", {}),
        );

        expect(results).toEqual([{ content: DISABLED, isError: true }]);
        expect(ran).toEqual([]);
      });
    });

    describe("tools-guardian:disabled-tool-stays-listed", () => {
      it("keeps the disabled tool listed and refuses each way to call it", async () => {
        const { listed, results, ran } = await runCalls(
          engine,
          call("hooked_locked", {}),
          call("executeTool", { tool_name: "hooked_locked", arguments: {} }),
          call("codemode", {
            code: "try { await tools.hooked_locked({}); } catch (error) { return error.message; }",
          }),
        );

        expect(listed).toContain("hooked_locked");
        expect(results.slice(0, 2)).toEqual([
          { content: DISABLED, isError: true },
          { content: DISABLED, isError: true },
        ]);
        expect(results[2]?.content).toContain(
          `1. hooked_locked: failed\n   ${DISABLED}`,
        );
        expect(ran).toEqual([]);
      });
    });

    describe("tools-guardian:plugin-tools-namespaced-deferred", () => {
      it("names plugin tools <plugin>_<tool> and defers the ones with no exposure", async () => {
        const { listed, results, ran } = await runCalls(
          engine,
          call("searchTools", { source: "hooked" }),
          call("executeTool", {
            tool_name: "hooked_lookup",
            arguments: { id: "7" },
          }),
        );

        expect(listed.filter((name) => name.startsWith("hooked"))).toEqual([
          "hooked_echo",
          "hooked_locked",
        ]);
        expect(JSON.parse(String(results[0]?.content))).toMatchObject({
          sources: [{ id: "hooked" }],
          tools: [{ tool_name: "hooked_lookup" }],
        });
        expect(results[1]).toEqual({ content: '{"id":"7"}', isError: false });
        expect(ran).toEqual(["lookup:7"]);
      });
    });
  },
);
