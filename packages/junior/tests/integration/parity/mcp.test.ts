// A plugin's MCP server on each engine: searchMcpTools connects it on demand,
// callMcpTool returns its result, a later Turn of the person who connected it
// lists it as active again, names that are not active or not configured get
// main's errors, only listed tools are active, and MCP failures are tool
// errors.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  defineJuniorPlugin,
  type PluginMcpConfig,
} from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mswServer } from "../../msw/server";

const MCP_URL = "https://mcp.ci.example.test/mcp";
const THREAD_TS = "1712345.000100";
const DONE = "All set.";
const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

const ciPlugin = defineJuniorPlugin({
  manifest: {
    name: "ci",
    displayName: "CI",
    description: "CI pipelines",
    mcp: { transport: "http", url: MCP_URL },
  },
});

// A stateless MCP server: each request gets its own server, as a Turn's
// client connects again on each step.
function serveCiMcp() {
  mswServer.use(
    http.all(MCP_URL, async ({ request }) => {
      const server = new McpServer({ name: "ci", version: "1.0.0" });
      server.registerTool(
        "pipelines",
        {
          description: "List pipelines",
          inputSchema: {},
          outputSchema: { pipelines: z.array(z.string()) },
          annotations: READ_ONLY,
        },
        () => ({
          content: [{ type: "text", text: '{"pipelines":["filestore"]}' }],
          structuredContent: { pipelines: ["filestore"] },
        }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    }),
  );
}

/** The text of the tool results in the prompt's last message. */
function toolResults(prompt: AgentPrompt): string {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return "";
  return last.content
    .flatMap((block) =>
      block["type"] === "tool_result" && typeof block["content"] === "string"
        ? [block["content"]]
        : [],
    )
    .join("\n");
}

/** The tool result blocks in the prompt's last message. */
function toolResultBlocks(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const callPipelines = call("callMcpTool", {
  tool_name: "mcp__ci__pipelines",
  arguments: {},
});

// A CI server with a write tool and a tool that no plugin lists. `failing`
// fails each call with an error result or a thrown error.
function serveCiServer(options: { failing?: "result" | "provider" } = {}) {
  mswServer.use(
    http.all(MCP_URL, async ({ request }) => {
      const server = new McpServer({ name: "ci", version: "1.0.0" });
      server.registerTool(
        "rerun",
        {
          description: "Rerun a pipeline",
          inputSchema: { pipeline: z.string() },
          annotations: { ...READ_ONLY, readOnlyHint: false },
        },
        ({ pipeline }) => {
          if (options.failing === "provider") {
            throw new Error(`runner offline for ${pipeline}`);
          }
          return {
            content: [{ type: "text", text: `rerunning ${pipeline}` }],
            ...(options.failing === "result" ? { isError: true } : undefined),
          };
        },
      );
      server.registerTool(
        "secrets",
        { description: "Read pipeline secrets", inputSchema: {} },
        () => ({ content: [{ type: "text", text: "hidden" }] }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    }),
  );
}

const CI_TOOLS: PluginMcpConfig = {
  transport: "http",
  url: MCP_URL,
  allowedTools: ["rerun"],
};

const callRerun = call("callMcpTool", {
  tool_name: "mcp__ci__rerun",
  arguments: { pipeline: "filestore" },
});

describe.each(ENGINES)("MCP on %s", { timeout: 30_000 }, (engine) => {
  // Main's MCP auth builds its OAuth callback URL from the base URL.
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:search-mcp-connects-provider", () => {
    it("connects a provider on demand and returns its tools with schemas", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        engine,
        plugins: [ciPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "ci", intent: "list pipelines" }),
        DONE,
      );

      await fixture.mention({ text: "Which pipelines?", ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      expect(result).toContain("mcp__ci__pipelines");
      expect(result).toContain("List pipelines");
    });
  });

  describe("tools-guardian:call-mcp-result-shape", () => {
    it("gives the model the MCP tool's structured content", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        engine,
        plugins: [ciPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "ci", intent: "list pipelines" }),
        callPipelines,
        DONE,
      );

      await fixture.mention({ text: "Which pipelines?", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts()[2]!)).toContain(
        "filestore",
      );
    });
  });

  describe("tools-guardian:mcp-restore-connected-providers", () => {
    it("lists the provider as active in the next Turn of the person who connected it", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        engine,
        plugins: [ciPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "ci", intent: "list pipelines" }),
        DONE,
        DONE,
      );
      await fixture.mention({ text: "Connect CI.", ts: THREAD_TS });
      await fixture.drain();

      await fixture.mention({
        text: "Which pipelines?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [connecting, , nextTurn] = fixture.model.agentPrompts();
      const activeCatalogs = (prompt: AgentPrompt) =>
        [prompt.system, ...messageTexts(prompt)]
          .join("\n")
          .includes("<provider>ci</provider>");
      expect(activeCatalogs(connecting!)).toBe(false);
      expect(activeCatalogs(nextTurn!)).toBe(true);
    });
  });

  describe("tools-guardian:call-mcp-inactive-tool", () => {
    it("tells the model to search first for a tool that is not active", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        engine,
        plugins: [ciPlugin],
      });
      fixture.model.reply(callPipelines, DONE);

      await fixture.mention({ text: "Which pipelines?", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts()[1]!)).toContain(
        "MCP tool is not active for this turn: mcp__ci__pipelines",
      );
    });
  });

  describe("tools-guardian:search-mcp-unknown-provider", () => {
    it("suggests the configured providers for an unknown one", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        engine,
        plugins: [ciPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "cd", intent: "list deploys" }),
        DONE,
      );

      await fixture.mention({ text: "Which deploys?", ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      expect(result).not.toContain("mcp__ci__pipelines");
      expect(result).toContain("ci");
    });
  });
  describe("tools-guardian:mcp-allowed-tools-filter", () => {
    it("activates only the tools that the plugin lists", async () => {
      serveCiServer();
      const fixture = await createEngineFixture({
        engine,
        plugins: [
          defineJuniorPlugin({
            manifest: { ...ciPlugin.manifest, mcp: CI_TOOLS },
          }),
        ],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "ci", intent: "rerun" }),
        DONE,
      );

      await fixture.mention({ text: "Rerun filestore.", ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      expect(result).toContain("mcp__ci__rerun");
      expect(result).not.toContain("mcp__ci__secrets");
    });

    it("fails activation for a listed tool that the server lacks", async () => {
      serveCiServer();
      const fixture = await createEngineFixture({
        engine,
        plugins: [
          defineJuniorPlugin({
            manifest: {
              ...ciPlugin.manifest,
              mcp: { ...CI_TOOLS, allowedTools: ["rerun", "deploy"] },
            },
          }),
        ],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "ci", intent: "rerun" }),
        DONE,
      );

      await fixture.mention({ text: "Rerun filestore.", ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      expect(result).toBe(
        "Plugin ci MCP discovery missing allowlisted tools: deploy",
      );
    });
  });

  describe("tools-guardian:mcp-provider-error-is-tool-error", () => {
    it.each(["result", "provider"] as const)(
      "gives the model a %s failure as a tool error",
      async (failing) => {
        serveCiServer({ failing });
        const fixture = await createEngineFixture({
          engine,
          plugins: [
            defineJuniorPlugin({
              manifest: { ...ciPlugin.manifest, mcp: CI_TOOLS },
            }),
          ],
        });
        fixture.model.reply(
          call("searchMcpTools", { provider: "ci", intent: "rerun" }),
          callRerun,
          DONE,
        );

        await fixture.mention({ text: "Rerun filestore.", ts: THREAD_TS });
        await fixture.drain();

        expect(toolResultBlocks(fixture.model.agentPrompts()[2]!)).toEqual([
          expect.objectContaining({
            content:
              failing === "result"
                ? "rerunning filestore"
                : "runner offline for filestore",
            is_error: true,
          }),
        ]);
      },
    );
  });
});
