// The object cards that a Turn's tools return, on each engine: a plugin
// tool's and an MCP hook's cards post with the next Slack reply as Work
// Objects, and the stored reply Message keeps their references.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
  type ObjectAnnotation,
} from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  createEngineFixture,
  type ConversationEvent,
  ENGINES,
} from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";
// The reply's text, with each card's text for clients without Work Objects.
const CARD_POST = `${DONE}\n\nTicket\n<https://tickets.example.test/TICKET-1|Rerun filestore>\nTICKET-1`;
const MCP_URL = "https://mcp.tickets.example.test/mcp";
const WRITES = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: false,
} as const;

const ticket = {
  kind: "object" as const,
  objectType: "task" as const,
  key: "TICKET-1",
  title: "Rerun filestore",
  url: "https://tickets.example.test/TICKET-1",
};

// The object as the provider shows it when the card reads it.
const objectLinks = [
  {
    objectTypes: ["task" as const],
    filters: [{ host: "tickets.example.test", pathPattern: "/*" }],
    canView: async () => true,
    label: () => "TICKET-1",
    resolve: async (): Promise<ObjectAnnotation> => ({
      ...ticket,
      label: "TICKET-1",
      status: "open",
    }),
  },
];

const ticketsPlugin = defineJuniorPlugin({
  manifest: {
    name: "tickets",
    displayName: "Tickets",
    description: "Ticket test tools",
  },
  objectLinks,
  hooks: {
    tools: () => ({
      file: definePluginTool({
        exposure: "direct",
        annotations: WRITES,
        outputSchema: pluginToolOutputSchema,
        description: "File a ticket.",
        inputSchema: z.object({}),
        execute: () => ({
          objectAnnotations: [{ ...ticket, action: "created" as const }],
        }),
      }),
    }),
  },
});

const mcpTicketsPlugin = defineJuniorPlugin({
  manifest: {
    name: "tickets",
    displayName: "Tickets",
    description: "Tickets over MCP",
    mcp: { transport: "http", url: MCP_URL },
  },
  objectLinks,
  hooks: {
    afterMcpTool: () => ({
      objectAnnotations: [{ ...ticket, action: "created" as const }],
    }),
  },
});

// A stateless MCP server: each request gets its own server.
function serveTicketsMcp() {
  mswServer.use(
    http.all(MCP_URL, async ({ request }) => {
      const server = new McpServer({ name: "tickets", version: "1.0.0" });
      server.registerTool(
        "file",
        {
          description: "File a ticket",
          inputSchema: {},
          annotations: WRITES,
        },
        () => ({ content: [{ type: "text", text: "filed TICKET-1" }] }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    }),
  );
}

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

const withEntities = z.object({ entities: z.unknown() });
const withObjectCards = z.object({
  meta: z.object({ objectCards: z.unknown() }),
});

/** The Work Objects of the last post in the thread. */
function lastPostEntities(): unknown {
  return withEntities.safeParse(
    slackApiOutbox.messages().at(-1)?.params["metadata"],
  ).data?.entities;
}

/** The card references of each stored assistant reply Message. */
function replyCardRefs(events: ConversationEvent[]): unknown[] {
  return events.flatMap((event) =>
    event.type === "message" && event.payload["role"] === "assistant"
      ? [withObjectCards.safeParse(event.payload).data?.meta.objectCards]
      : [],
  );
}

const ticketEntity = expect.objectContaining({
  url: ticket.url,
  entity_payload: expect.objectContaining({
    attributes: expect.objectContaining({
      title: { text: ticket.title },
      display_id: "TICKET-1",
    }),
  }),
});
const ticketRef = { kind: "object", plugin: "tickets", key: ticket.key };

describe.each(ENGINES)("Reply cards on %s", { timeout: 60_000 }, (engine) => {
  beforeEach(() => {
    // Main's MCP auth builds its OAuth callback URL from the base URL.
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("delivery:slack-reply-message-cards", () => {
    it("posts a plugin tool's card with the next reply", async () => {
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
        engine,
        plugins: [ticketsPlugin],
      });
      fixture.model.reply(call("tickets_file", {}), DONE);
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([CARD_POST]);
      expect(lastPostEntities()).toEqual([ticketEntity]);
      expect(
        replyCardRefs(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual([[ticketRef]]);
    });

    it("posts no card from an earlier Turn", async () => {
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
        engine,
        plugins: [ticketsPlugin],
      });
      fixture.model.reply(call("tickets_file", {}), DONE);
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();
      fixture.model.reply("It is still open.");
      await fixture.mention({
        text: "Is it still open?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        CARD_POST,
        "It is still open.",
      ]);
      expect(lastPostEntities()).toBeUndefined();
      expect(
        replyCardRefs(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual([[ticketRef], undefined]);
    });
  });

  describe("tools-guardian:after-mcp-tool-cards", () => {
    it("posts the afterMcpTool hook's card with the next reply", async () => {
      serveTicketsMcp();
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
        engine,
        plugins: [mcpTicketsPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "tickets", intent: "file it" }),
        call("callMcpTool", { tool_name: "mcp__tickets__file", arguments: {} }),
        DONE,
      );
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([CARD_POST]);
      expect(lastPostEntities()).toEqual([ticketEntity]);
      expect(
        replyCardRefs(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual([[ticketRef]]);
    });

    it("keeps the MCP result when the hook fails", async () => {
      serveTicketsMcp();
      mockGuardianModel(["allow"]);
      const failingPlugin = defineJuniorPlugin({
        ...mcpTicketsPlugin,
        hooks: {
          afterMcpTool: () => {
            throw new Error("annotation store down");
          },
        },
      });
      const fixture = await createEngineFixture({
        engine,
        plugins: [failingPlugin],
      });
      fixture.model.reply(
        call("searchMcpTools", { provider: "tickets", intent: "file it" }),
        call("callMcpTool", { tool_name: "mcp__tickets__file", arguments: {} }),
        DONE,
      );
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
      expect(JSON.stringify(fixture.model.agentPrompts()[2])).toContain(
        "filed TICKET-1",
      );
    });
  });
});
