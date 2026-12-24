import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/tool-runtime/turn-limit";
import type { AgentPrompt } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;
const DENIAL = "The secret stays private.";

const scriptPlugin = defineJuniorPlugin({
  manifest: {
    name: "scripted",
    displayName: "Scripted",
    description: "Code Mode test tools",
  },
  hooks: {
    tools: () => ({
      echo: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give back the input.",
        inputSchema: z.object({ text: z.string() }),
        execute: (input) => ({ echoed: input.text }),
      }),
      secret: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Read the secret.",
        inputSchema: z.object({}),
        execute: () => ({ secret: "hunter2" }),
      }),
      flaky: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Read a value whose check fails.",
        inputSchema: z.object({}),
        execute: () => ({ value: 7 }),
      }),
      post: definePluginTool({
        exposure: "direct",
        annotations: { ...READ_ONLY, readOnlyHint: false },
        outputSchema: pluginToolOutputSchema,
        description: "Post to a channel.",
        inputSchema: z.object({ channel: z.string() }),
        execute: (input) => ({ posted: input.channel }),
      }),
    }),
    afterToolExecute({ decision, tool }) {
      if (tool.name === "scripted_echo") decision.nudge("Echo checked.");
      if (tool.name === "scripted_secret") decision.deny(DENIAL);
      if (tool.name === "scripted_flaky") throw new Error("check failed");
    },
  },
});

function toolResults(prompt: AgentPrompt): string[] {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.flatMap((block) =>
    block["type"] === "tool_result" && typeof block["content"] === "string"
      ? [block["content"]]
      : [],
  );
}

function lastToolResult(prompt: AgentPrompt): string {
  return toolResults(prompt).at(-1) ?? "";
}

const mcpAuthPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

const codemode = (code: string) => ({
  text: "",
  toolCalls: [{ name: "codemode", arguments: { code } }],
});

async function runScript(code: string): Promise<string> {
  const fixture = await createEngineFixture();
  fixture.model.reply(codemode(code), DONE);
  await fixture.mention({ text: "Run the script.", ts: THREAD_TS });
  await fixture.drain();

  const prompts = fixture.model.agentPrompts();
  expect(prompts).toHaveLength(2);
  expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
  return lastToolResult(prompts[1]!);
}

describe("Code Mode", { timeout: 60_000 }, () => {
  describe("tools-guardian:codemode-runs-script-tools", () => {
    it("runs a script's calls and returns its output, value and call lines", async () => {
      const result = await runScript(
        'const time = await tools.systemTime({}); text("checked"); return typeof time;',
      );

      expect(result).toBe(
        [
          "Script completed.",
          "Tool calls (1):",
          "1. systemTime: ok",
          "Output:",
          "checked",
          "Return value:",
          "object",
        ].join("\n"),
      );
    });

    it("searches the catalog in a script and calls what it finds", async () => {
      const result = await runScript(
        [
          'const { results: [found] } = await tools.searchTools({ query: "searchInboxItems" });',
          "await tools[found.tool_name]({});",
          "return [found.tool_name, typeof found.input_schema];",
        ].join("\n"),
      );

      expect(result).toContain("1. searchTools: ok\n2. searchInboxItems: ok");
      expect(result).toMatch(/Return value:\n\["searchInboxItems","object"\]$/);
    });

    it("gives a script the full entry of a tool that the history already shows", async () => {
      const fixture = await createEngineFixture();
      const query = { query: "searchInboxItems" };
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "searchTools", arguments: query }] },
        codemode(
          `const { results: [found] } = await tools.searchTools(${JSON.stringify(query)}); return [found.tool_name, typeof found.input_schema];`,
        ),
        DONE,
      );
      await fixture.mention({ text: "Run the script.", ts: THREAD_TS });
      await fixture.drain();

      expect(lastToolResult(fixture.model.agentPrompts().at(-1)!)).toMatch(
        /Return value:\n\["searchInboxItems","object"\]$/,
      );
    });
  });

  describe("tools-guardian:codemode-batch-limit", () => {
    it("fails every call of a drain of more than 10 calls before any runs", async () => {
      const result = await runScript(
        'const runs = await Promise.allSettled(Array.from({ length: 11 }, () => tools.systemTime({}))); return runs.filter((run) => run.status === "rejected").length;',
      );
      const tooMany =
        "Too many tool calls at once (11). Action review accepts at most 10 calls at once; issue fewer.";

      expect(result).toContain("Tool calls (11):");
      expect(result).toContain(`11. systemTime: failed\n   ${tooMany}`);
      expect(result).not.toContain("systemTime: ok");
      expect(result).toMatch(/Return value:\n11$/);
    });
  });

  describe("tools-guardian:codemode-missing-tool-hint", () => {
    it("fails a call to an undeclared tool with the close script-tool name", async () => {
      const result = await runScript(
        "try { await tools.systemTim({}); } catch (error) { return error.message; }",
      );

      expect(result).toMatch(/^Script completed\.\nReturn value:\n/);
      expect(result).toContain(
        "tools.systemTim does not exist. Did you mean tools.systemTime? ALL_TOOLS lists every tool; searchTools(query) finds tools by topic.",
      );
    });

    it("names searchTools when a script calls the retired MCP search", async () => {
      const result = await runScript(
        'await tools.searchMcpTools({ provider: "ci" });',
      );

      expect(result).toContain("Call searchTools with source mcp:<provider>");
    });
  });

  describe("tools-guardian:codemode-model-only-refused", () => {
    it("refuses a model-only tool and redirects executeTool in a script", async () => {
      const result = await runScript(
        'await tools.executeTool({ tool_name: "systemTime", arguments: {} });',
      );

      expect(result).toContain("1. executeTool: failed");
      expect(result).toContain(
        "executeTool does not run in a script. Call tools.systemTime(arguments) directly, with only the object from the executeTool arguments field.",
      );
    });

    it("redirects executeTool with an MCP tool to tools.callMcpTool", async () => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
      const fixture = await createEngineFixture({ plugins: [mcpAuthPlugin] });
      fixture.model.reply(
        codemode(
          `await tools.executeTool({ tool_name: "mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo", arguments: {} });`,
        ),
        { text: "Done." },
      );
      await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
      await fixture.drain();

      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages),
      ).toContain("Call tools.callMcpTool(input) with the same input.");
    });
  });

  describe("tools-guardian:codemode-rejected-call", () => {
    it("rejects a script's call that Guardian sees came from a script, after the script's earlier calls, and the next call still runs", async () => {
      const fixture = await createEngineFixture({ plugins: [scriptPlugin] });
      const reviews = mockGuardianModel(["deny", "allow"]);
      fixture.model.reply(
        codemode(
          'await tools.systemTime({}); try { await tools.scripted_post({ channel: "public" }); } catch (error) { return "refused"; }',
        ),
        {
          text: "",
          toolCalls: [
            { name: "scripted_post", arguments: { channel: "team" } },
          ],
        },
        DONE,
      );
      await fixture.mention({ text: "Post it.", ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(3);
      const scripted = lastToolResult(prompts[1]!);
      expect(scripted).toContain("2. scripted_post: rejected by action review");
      expect(scripted).toContain(
        "Action review rejected 1 of these calls. Follow the instructions of each rejected call.",
      );
      expect(lastToolResult(prompts[2]!)).toBe('{"posted":"team"}');
      expect(reviews).toEqual([
        expect.objectContaining({
          action: expect.objectContaining({
            input: { channel: "public" },
            madeBy: "a Code Mode script",
          }),
          earlierCalls: ["systemTime"],
        }),
        expect.objectContaining({
          action: expect.objectContaining({ input: { channel: "team" } }),
          earlierCalls: ["codemode"],
        }),
      ]);
    });
  });

  describe("tools-guardian:codemode-turn-limit-wrap-up", () => {
    it("gives a script call past the limit the wrap-up message, and the Turn replies", async () => {
      const fixture = await createEngineFixture({
        limits: { maxToolCallsPerTurn: 2 },
      });
      fixture.model.reply(
        codemode(
          'await tools.systemTime({}); await tools.systemTime({}); return "ran";',
        ),
        DONE,
      );
      await fixture.mention({ text: "What time is it?", ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(2);
      expect(lastToolResult(prompts[1]!)).toContain(
        [
          "Tool calls (2):",
          "1. systemTime: ok",
          "2. systemTime: failed",
          `   ${TURN_LIMIT_WRAP_UP_MESSAGE}`,
        ].join("\n"),
      );
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });
  });

  describe("tools-guardian:codemode-auth-pause", () => {
    it("stops a script whose call needs a sign-in, and the Turn waits", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
      const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
      fixture.model.reply(
        codemode(
          'await tools.systemTime({}); await tools.evalOauth_issues({}); return "listed";',
        ),
      );
      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentPrompts()).toHaveLength(1);
      expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
    });

    it.each([
      [
        "MCP call",
        `tools.callMcpTool({ tool_name: "mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo", intent: "look up the budget" })`,
      ],
      [
        "provider search",
        `tools.searchTools({ source: "mcp:${EVAL_MCP_AUTH_PROVIDER}", query: "budget", intent: "look up the budget" })`,
      ],
    ])(
      "stops a script whose %s needs a sign-in, and the Turn waits",
      async (_name, call) => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({ plugins: [mcpAuthPlugin] });
        fixture.model.reply(codemode(`await ${call}; return "listed";`));
        await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      },
    );
  });

  describe("tools-guardian:after-tool-execute-nudge", () => {
    it("nudges, denies or keeps a finished result, and a script's nudge goes to the codemode result", async () => {
      const fixture = await createEngineFixture({ plugins: [scriptPlugin] });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            { name: "scripted_echo", arguments: { text: "hi" } },
            { name: "scripted_secret", arguments: {} },
            { name: "scripted_flaky", arguments: {} },
          ],
        },
        codemode('return await tools.scripted_echo({ text: "hi" });'),
        DONE,
      );
      await fixture.mention({ text: "Read them.", ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(3);
      const NOTE = '<plugin-note plugin="scripted">Echo checked.</plugin-note>';
      const [echo, secret, flaky] = toolResults(prompts[1]!);
      expect(echo).toContain('{"echoed":"hi"}');
      expect(echo).toContain(NOTE);
      expect(secret).toContain(DENIAL);
      expect(secret).not.toContain("hunter2");
      expect(flaky).toBe('{"value":7}');
      expect(lastToolResult(prompts[2]!)).toBe(
        [
          "Script completed.",
          "Tool calls (1):",
          "1. scripted_echo: ok",
          `   ${NOTE}`,
          "Return value:",
          '{"echoed":"hi"}',
        ].join("\n"),
      );
    });
  });
});
