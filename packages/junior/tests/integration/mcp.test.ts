import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  defineJuniorPlugin,
  type PluginMcpConfig,
} from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../fixtures/service-account-mcp";
import { DENIED_REASON, mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../msw/handlers/eval-mcp-auth";
import { mswServer } from "../msw/server";

const MCP_URL = "https://mcp.ci.example.test/mcp";
const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const DONE = "All set.";
const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

const REPORT_PDF = Buffer.from("%PDF-1.7 filestore report");

const ciPlugin = defineJuniorPlugin({
  manifest: {
    name: "ci",
    displayName: "CI",
    description: "CI pipelines",
    mcp: { transport: "http", url: MCP_URL },
  },
});

function serveCiMcp(): Record<string, unknown>[] {
  const reruns: Record<string, unknown>[] = [];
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
      server.registerTool(
        "report",
        {
          description: "Download the pipeline report",
          inputSchema: {},
          annotations: READ_ONLY,
        },
        () => ({
          content: [
            {
              type: "resource",
              resource: {
                uri: "ci://reports/1?name=filestore report.pdf",
                mimeType: "application/pdf",
                blob: REPORT_PDF.toString("base64"),
              },
            },
          ],
        }),
      );
      server.registerTool(
        "rerun",
        {
          description: "Rerun a pipeline",
          inputSchema: { pipeline: z.string() },
          annotations: { ...READ_ONLY, readOnlyHint: false },
        },
        (input) => {
          reruns.push(input);
          return { content: [{ type: "text", text: "Rerun started." }] };
        },
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    }),
  );
  return reruns;
}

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
const searchCi = call("searchMcpTools", {
  provider: "ci",
  intent: "rerun a pipeline",
});
const callRerun = call("callMcpTool", {
  tool_name: "mcp__ci__rerun",
  arguments: { pipeline: "filestore" },
});
const RERUN_ASK = "Rerun filestore.";
const REVIEW_LIMIT =
  "Action review rejected three consecutive tool execution attempts.";
const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: { transport: "http", url: EVAL_MCP_SERVER_URL },
  },
});
const searchBudget = call("searchMcpTools", {
  provider: EVAL_MCP_AUTH_PROVIDER,
  intent: "look up the budget",
});
const TIMEOUT = { status: 408, message: "Request timed out" };

const lastHitLimit = (fixture: Fixture) =>
  toolResults(fixture.model.agentPrompts().at(-1)!).includes(REVIEW_LIMIT);

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function askToRerun(fixture: Fixture) {
  fixture.model.reply(searchCi, callRerun, DONE);
  await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
  await fixture.drain();
}

const reviewedEvents = async (fixture: Fixture) =>
  (await fixture.events(fixture.threadId(THREAD_TS))).filter(
    (event) => event.type === "guardian_action_reviewed",
  );

describe("MCP", { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:search-mcp-connects-provider", () => {
    it("connects a provider on demand and returns its tools with schemas", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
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
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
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

    it("saves a binary resource in the Sandbox and gives the model its path", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      fixture.model.reply(
        call("callMcpTool", { tool_name: "mcp__ci__report", arguments: {} }),
        DONE,
      );

      await fixture.mention({ text: "Read the report.", ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      const path = result.match(/to (\/tmp\/jr\/mcp-files\/\S+\.pdf)\./)?.[1];
      expect(path).toMatch(/\/0-filestore_report\.pdf$/);
      expect(await fixture.sandbox.readFile(path!)).toEqual(REPORT_PDF);
    });
  });

  describe("tools-guardian:mcp-restore-connected-providers", () => {
    it("lists the provider as active in the next Turn of the person who connected it", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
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

  describe("model-prompt:thread-sections-after-shared-block", () => {
    it("sends the same shared system block from Threads with different active MCP catalogs", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      fixture.model.reply(DONE, searchCi, DONE, DONE);
      await fixture.mention({ text: "Hello.", ts: "1712346.000100" });
      await fixture.drain();
      await fixture.mention({ text: "Connect CI.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(10 * 60);
      await fixture.mention({
        text: "Which pipelines?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [plain, , , connected] = fixture.model.agentPrompts();
      const ACTIVE = "<provider>ci</provider>";
      expect(plain!.system).not.toContain(ACTIVE);
      expect(connected!.systemBlocks[1]).toContain(ACTIVE);
      expect(connected!.systemBlocks[0]).toBe(plain!.systemBlocks[0]);
    });
  });

  describe("tools-guardian:call-mcp-connects-provider", () => {
    it("connects the provider of a tool that is not active, and runs the call", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["allow"]);
      fixture.model.reply(callPipelines, DONE);

      await fixture.mention({ text: "Which pipelines?", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts()[1]!)).toContain(
        "filestore",
      );
    });

    it("names the provider's tools for a tool that it does not have", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["allow"]);
      fixture.model.reply(
        call("callMcpTool", { tool_name: "mcp__ci__deploy", arguments: {} }),
        DONE,
      );

      await fixture.mention({ text: "Deploy filestore.", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts()[1]!)).toBe(
        "MCP provider ci has no tool mcp__ci__deploy. Its tools: mcp__ci__pipelines, mcp__ci__report, mcp__ci__rerun.",
      );
    });

    it("gives the tool's input schema with an error result", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["allow"]);
      fixture.model.reply(
        call("callMcpTool", { tool_name: "mcp__ci__rerun", arguments: {} }),
        DONE,
      );

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      const result = toolResults(fixture.model.agentPrompts()[1]!);
      expect(result).toContain("Input validation error");
      expect(result).toContain('Input schema of mcp__ci__rerun: {"');
      expect(result).toContain('"required":["pipeline"]');
      expect(reruns).toEqual([]);
    });
  });

  describe("tools-guardian:search-mcp-unknown-provider", () => {
    it("suggests the configured providers for an unknown one", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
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

  describe("tools-guardian:decision-recorded", () => {
    it("records Guardian's decision on a call that writes, and then runs it", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      const reviews = mockGuardianModel(["allow"]);

      await askToRerun(fixture);

      expect(reviews).toEqual([
        expect.objectContaining({
          action: expect.objectContaining({
            input: {
              tool_name: "mcp__ci__rerun",
              arguments: { pipeline: "filestore" },
            },
          }),
          messages: [`[instruction] ${RERUN_ASK}`],
        }),
      ]);
      expect(await reviewedEvents(fixture)).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            toolName: "mcp__ci__rerun",
            decision: "allow",
          }),
        }),
      ]);
      expect(reruns).toEqual([{ pipeline: "filestore" }]);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });

    it("does not run a call that Guardian denies, and tells the model why", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["deny"]);

      await askToRerun(fixture);

      expect(reruns).toEqual([]);
      expect(toolResults(fixture.model.agentPrompts()[2]!)).toContain(
        DENIED_REASON,
      );
      expect(await reviewedEvents(fixture)).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ decision: "deny" }),
        }),
      ]);
    });
  });

  describe("tools-guardian:deny-limit", () => {
    it("counts rejections across the Turn's steps, and the third says not to retry", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["deny", "deny", "deny"]);
      fixture.model.reply(searchCi, callRerun, callRerun, callRerun, DONE);

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(
        [2, 3, 4].map((index) =>
          toolResults(prompts[index]!).includes(REVIEW_LIMIT),
        ),
      ).toEqual([false, false, true]);
      expect(reruns).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });

    it("starts the count again after an allowed attempt in an earlier step", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["deny", "allow", "deny", "deny"]);
      fixture.model.reply(
        searchCi,
        callRerun,
        callRerun,
        callRerun,
        callRerun,
        DONE,
      );

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(
        [2, 3, 4, 5].map((index) =>
          toolResults(prompts[index]!).includes(REVIEW_LIMIT),
        ),
      ).toEqual([false, false, false, false]);
    });
  });

  describe("tools-guardian:deny-limit-resume", () => {
    it("starts the count again after a sign-in wait", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        plugins: [ciPlugin, budgetPlugin],
      });
      mockGuardianModel(["deny", "deny", "deny"]);
      fixture.model.reply(
        searchCi,
        callRerun,
        callRerun,
        searchBudget,
        callRerun,
        DONE,
      );

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();
      const [link] = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      await fixture.approve(link!);
      await fixture.drain();

      expect(fixture.model.agentPrompts()).toHaveLength(6);
      expect(lastHitLimit(fixture)).toBe(false);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });

    it("starts the count again in the slice after a time limit", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({
        limits: { turnTimeoutMs: 3_000 },
        plugins: [ciPlugin],
      });
      mockGuardianModel(["deny", "deny", "deny"]);
      fixture.model.reply(
        searchCi,
        callRerun,
        callRerun,
        heldReply(callRerun),
        callRerun,
        DONE,
      );

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(lastHitLimit(fixture)).toBe(false);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });
  });

  describe("model-prompt:provider-retry-shared-deadline", () => {
    it("counts rejections per model request", async () => {
      serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["deny", "deny", "deny"]);
      fixture.model.reply(
        searchCi,
        callRerun,
        callRerun,
        { text: "", error: TIMEOUT },
        callRerun,
        DONE,
      );

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(lastHitLimit(fixture)).toBe(false);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });
  });

  describe("tools-guardian:review-unavailable-fails-closed", () => {
    it("does not run a call whose review cannot run", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["unavailable"]);
      fixture.model.reply(searchCi, callRerun);

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(reruns).toEqual([]);
      expect(fixture.model.agentPrompts()).toHaveLength(2);
      const [reply] = fixture.slackPosts(THREAD_TS);
      expect(reply).toContain("used for action review");
      expect(reply).toContain("rejected this request as invalid");
      expect(reply).toMatch(/event_id=\w+/);

      fixture.model.reply(DONE);
      await fixture.mention({
        text: "Did it rerun?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      const next = fixture.model.agentPrompts().at(-1)!.messages;
      expect(next).toContainEqual(
        expect.objectContaining({
          role: "user",
          content: [
            expect.objectContaining({
              type: "tool_result",
              content: '{"aborted":true,"target":"callMcpTool"}',
              is_error: false,
            }),
          ],
        }),
      );
    });
    it("names an executeTool call's catalog tool as its target", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["unavailable"]);
      const rerun = callRerun.toolCalls[0]!;
      fixture.model.reply(searchCi, {
        text: "",
        toolCalls: [
          {
            name: "executeTool",
            arguments: { tool_name: rerun.name, arguments: rerun.arguments },
          },
        ],
      });

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();
      fixture.model.reply(DONE);
      await fixture.mention({
        text: "Did it rerun?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(reruns).toEqual([]);
      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages),
      ).toContain(JSON.stringify(`{"aborted":true,"target":"${rerun.name}"}`));
    });
    it("runs no call of its step", async () => {
      const reruns = serveCiMcp();
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      mockGuardianModel(["unavailable"]);
      const rerun = callRerun.toolCalls[0]!;
      fixture.model.reply(searchCi, {
        text: "",
        toolCalls: [rerun, { ...rerun, arguments: { ...rerun.arguments } }],
      });

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();
      fixture.model.reply(DONE);
      await fixture.mention({
        text: "Did it rerun?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(reruns).toEqual([]);
      const aborted = expect.objectContaining({
        content: '{"aborted":true,"target":"callMcpTool"}',
        is_error: false,
      });
      const next = fixture.model.agentPrompts().at(-1)!.messages;
      expect(next).toContainEqual(
        expect.objectContaining({ role: "user", content: [aborted, aborted] }),
      );
    });
  });

  describe("tools-guardian:review-unavailable-fails-closed", () => {
    describe("tools-guardian:mcp-provider-kept-after-failed-turn", () => {
      it("runs the other call of the batch, and fails the Turn, when one call cannot be reviewed", async () => {
        const reruns = serveCiMcp();
        const fixture = await createEngineFixture({ plugins: [ciPlugin] });
        mockGuardianModel(["unavailable"]);
        fixture.model.reply(searchCi, {
          text: "",
          toolCalls: [
            { name: "systemTime", arguments: {} },
            callRerun.toolCalls[0]!,
          ],
        });

        await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(reruns).toEqual([]);
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        const [reply] = fixture.slackPosts(THREAD_TS);
        expect(reply).toContain("used for action review");

        fixture.model.reply(DONE);
        await fixture.mention({
          text: "Did it rerun?",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        expect(fixture.model.agentPrompts().at(-1)!.messages).toContainEqual({
          role: "user",
          content: [
            expect.objectContaining({
              content: expect.stringContaining('"unix_ms":'),
              is_error: false,
            }),
            expect.objectContaining({
              content: '{"aborted":true,"target":"callMcpTool"}',
              is_error: false,
            }),
          ],
        });
        expect(
          messageTexts(fixture.model.agentPrompts().at(-1)!).some((text) =>
            text.includes(
              'Updated system prompt section "active-mcp-catalogs"',
            ),
          ),
        ).toBe(true);
      });
    });
  });

  describe("tools-guardian:review-scope", () => {
    it("gives the model a failed connect as a tool error, with no review", async () => {
      mswServer.use(
        http.all(MCP_URL, () => new HttpResponse(null, { status: 503 })),
      );
      const fixture = await createEngineFixture({ plugins: [ciPlugin] });
      const reviews = mockGuardianModel([]);
      fixture.model.reply(searchCi, DONE);

      await fixture.mention({ text: RERUN_ASK, ts: THREAD_TS });
      await fixture.drain();

      const prompt = fixture.model.agentPrompts()[1]!;
      expect(prompt.messages.at(-1)?.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "tool_result", is_error: true }),
        ]),
      );
      expect(reviews).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
    });
  });

  describe("tools-guardian:mcp-service-account-missing", () => {
    it("answers a person who never connected, until the Admin disconnects it", async () => {
      useServiceAccountMcpServer();
      const fixture = await createEngineFixture({ plugins: [docsPlugin] });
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
      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[5]!)).not.toContain("access-");
      expect(toolResults(prompts[4]!)).toBe(
        "Docs is not available yet. This app uses a shared Docs account for everyone, and an admin must connect it on the dashboard Admin page.",
      );
      expect(toolResults(prompts[5]!)).toBe(toolResults(prompts[4]!));
      expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE, DONE]);
    });
  });

  describe("tools-guardian:mcp-allowed-tools-filter", () => {
    it("activates only the tools that the plugin lists", async () => {
      serveCiServer();
      const fixture = await createEngineFixture({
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
