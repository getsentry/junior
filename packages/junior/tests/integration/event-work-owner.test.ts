import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
  type PluginWorkOwner,
} from "@sentry/junior-plugin-api";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { SPARE_STEPS, calls, startAgent } from "../fixtures/agent-teams";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { mswServer } from "../msw/server";

const testApp = useAppContext();
const THREAD_TS = "1712345.000900";
const CHANGE = "change-1";
const EVENT_ROUTE = "/work-owner/change-comments";
const MCP_URL = "https://mcp.demo.example.test/mcp";

const owners: Array<{ task: string; owner: PluginWorkOwner | undefined }> = [];

const changePlugin = defineJuniorPlugin({
  manifest: {
    name: "demo",
    displayName: "Demo",
    description: "Demo",
    mcp: { transport: "http", url: MCP_URL },
  },
  events: {
    resourceTypes: [
      { type: "change", supportedEvents: ["change.comment.created"] },
    ],
    events: { "change.comment.created": { reach: "resource" } },
  },
  hooks: {
    commandEnv: async (ctx) => {
      owners.push({ task: "command", owner: await ctx.resolveWorkOwner() });
    },
    beforeMcpTool: async (ctx) => {
      owners.push({ task: "mcp", owner: await ctx.resolveWorkOwner() });
    },
    routes: (ctx) => [
      {
        path: EVENT_ROUTE,
        method: "POST",
        handler: async () => {
          await ctx.events.publish({
            eventKey: "review",
            eventType: "change.comment.created",
            identifier: CHANGE,
            occurredAtMs: Date.now(),
            trustedSummary: "Comment review.",
            author: {
              handle: "reviewer",
              subjectId: "2002",
              text: "Please split the fix out.",
            },
          });
          return new Response(null, { status: 202 });
        },
      },
    ],
    tools: () => ({
      owner: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "Name the Work owner.",
        inputSchema: z.object({ task: z.string() }),
        execute: async ({ task }, _options, ctx) => {
          owners.push({ task, owner: await ctx.resolveWorkOwner() });
          return { ok: true };
        },
      }),
    }),
  },
});

const askOwner = (task: string) =>
  calls({ name: "demo_owner", arguments: { task } });

function serveDemoMcp() {
  mswServer.use(
    http.all(MCP_URL, async ({ request }) => {
      const server = new McpServer({ name: "demo", version: "1.0.0" });
      server.registerTool(
        "ping",
        {
          description: "Ping",
          inputSchema: {},
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: true,
          },
        },
        () => ({ content: [{ type: "text", text: "pong" }] }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    }),
  );
}

async function runEventTurn(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
) {
  fixture.model.replyIn("TASK-SPLIT", askOwner("child"), ...SPARE_STEPS);
  fixture.model.reply(
    "Watching.",
    calls(
      { name: "demo_owner", arguments: { task: "event" } },
      {
        name: "searchMcpTools",
        arguments: { provider: "demo", intent: "ping" },
      },
    ),
    calls({ name: "bash", arguments: { command: "true" } }),
    calls(
      {
        name: "callMcpTool",
        arguments: { tool_name: "mcp__demo__ping", arguments: {} },
      },
      startAgent({ task: "TASK-SPLIT." }),
    ),
    ...SPARE_STEPS,
  );
  await fixture.mention({ text: "watch the change", ts: THREAD_TS });
  await fixture.drain();
  await fixture.watch({
    threadId: fixture.threadId(THREAD_TS),
    events: ["change.comment.created"],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: CHANGE,
    intent: "Maintain the change.",
    label: "Demo change 1",
    namespace: "demo",
    resourceType: "change",
  });

  await fixture.pluginRoute(EVENT_ROUTE, {});
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
}

describe("Work owner of an Event Turn on core", { timeout: 60_000 }, () => {
  it("is the Trusted author of the Event, in its MCP calls, its commands, and a child agent that it starts", async () => {
    owners.length = 0;
    serveDemoMcp();
    const fixture = await createEngineFixture({
      plugins: [changePlugin],
    });
    await seedLinkedPerson(testApp(), {
      email: "starter@example.com",
      slackUserId: TEST_USER_ID,
    });
    await seedLinkedPerson(testApp(), {
      email: "reviewer@example.com",
      linked: { handle: "reviewer", provider: "demo", subjectId: "2002" },
      slackUserId: "U456",
    });
    await runEventTurn(fixture);

    expect(
      owners.map(({ task, owner }) => ({
        task,
        email: owner?.kind === "person" ? owner.user?.email : undefined,
      })),
    ).toEqual([
      { task: "event", email: "reviewer@example.com" },
      { task: "command", email: "reviewer@example.com" },
      { task: "mcp", email: "reviewer@example.com" },
      { task: "child", email: "reviewer@example.com" },
    ]);
  });

  it("is nobody when the Event author is not verified, not the person who started the Thread", async () => {
    owners.length = 0;
    serveDemoMcp();
    const fixture = await createEngineFixture({
      plugins: [changePlugin],
    });
    await seedLinkedPerson(testApp(), {
      email: "starter@example.com",
      slackUserId: TEST_USER_ID,
    });
    await runEventTurn(fixture);

    expect(owners).toEqual([
      { task: "event", owner: undefined },
      { task: "command", owner: undefined },
      { task: "mcp", owner: undefined },
      { task: "child", owner: undefined },
    ]);
  });
});
