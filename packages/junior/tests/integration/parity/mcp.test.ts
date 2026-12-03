// A plugin's MCP server on each engine: searchMcpTools connects it on demand,
// callMcpTool returns its result, a later Turn of the person who connected it
// lists it as active again, and names that are not active or not configured get
// main's errors.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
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

// Only the Admin's service account may use it, for `search`.
const docsPlugin = defineJuniorPlugin({
  manifest: {
    name: "docs-mcp",
    displayName: "Docs",
    description: "Docs MCP server",
    mcp: {
      transport: "http",
      url: SERVICE_ACCOUNT_MCP_URL,
      allowedTools: ["search", "create"],
    },
    accounts: { userOAuth: false, serviceAccount: { tools: ["search"] } },
  },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const callPipelines = call("callMcpTool", {
  tool_name: "mcp__ci__pipelines",
  arguments: {},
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

  describe("an Admin's service account", () => {
    it("answers a person who never connected, until the Admin disconnects it", async () => {
      useServiceAccountMcpServer();
      const fixture = await createEngineFixture({
        engine,
        plugins: [docsPlugin],
      });
      const searchDocs = [
        call("searchMcpTools", { provider: "docs-mcp", intent: "search docs" }),
        call("callMcpTool", { tool_name: "mcp__docs-mcp__search" }),
      ];
      fixture.model.reply(...searchDocs, DONE, ...searchDocs, DONE);

      await fixture.connectServiceAccount("docs-mcp", SERVICE_ACCOUNT_MCP_CODE);
      await fixture.mention({ text: "Search the docs", ts: THREAD_TS });
      await fixture.drain();
      expect(toolResults(fixture.model.agentPrompts()[2]!)).toContain(
        "access-1",
      );

      await fixture.disconnectServiceAccount("docs-mcp");
      await fixture.mention({
        text: "Search them again",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      expect(toolResults(fixture.model.agentPrompts()[5]!)).not.toContain(
        "access-",
      );
    });
  });
});
