import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  rootResults,
  startAgent,
} from "../fixtures/agent-teams";
import { heldReply } from "../fixtures/ai-gateway";
import { createEngineFixture, type ThreadEvent } from "../fixtures/engine";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  objectLinks,
  ticket,
  ticketRef,
  ticketsPlugin,
  WRITES,
} from "../fixtures/tickets-plugin";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
const DASHBOARD_URL = "https://junior.example.test";
const DONE = "All set.";
const CARD_POST = `${DONE}\n\nTicket\n<https://tickets.example.test/TICKET-1|Rerun filestore>\nTICKET-1`;
const MCP_URL = "https://mcp.tickets.example.test/mcp";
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

function lastPostEntities(): unknown {
  return withEntities.safeParse(
    slackApiOutbox.messages().at(-1)?.params["metadata"],
  ).data?.entities;
}

function replyCardRefs(events: ThreadEvent[]): unknown[] {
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

describe("Reply cards", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("delivery:slack-reply-message-cards", () => {
    it("posts a plugin tool's card with the next reply", async () => {
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({ plugins: [ticketsPlugin] });
      fixture.model.reply(call("tickets_file", {}), DONE);
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([CARD_POST]);
      expect(lastPostEntities()).toEqual([ticketEntity]);
      expect(
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([[ticketRef]]);
    });

    it("posts no card from an earlier Turn", async () => {
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({ plugins: [ticketsPlugin] });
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
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([[ticketRef], undefined]);
    });
  });

  describe("agent-teams:result-cards-with-parent-reply", () => {
    it("posts a blocked child's card with the reply of the Turn its result starts", async () => {
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({ plugins: [ticketsPlugin] });
      fixture.model.reply(
        call("startAgent", startAgent({ task: "TASK-CARD." }).arguments),
        "Started.",
        DONE,
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "TASK-CARD",
        call("tickets_file", {}),
        call("reportBlocked", { missing: "A person must close TICKET-1." }),
        ...SPARE_STEPS,
      );
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Started.", CARD_POST]);
      expect(lastPostEntities()).toEqual([ticketEntity]);
      expect(
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([undefined, [ticketRef]]);
    });

    it("posts a child's card with the reply after a sign-in when the result's own Turn ends without a reply", async () => {
      mockGuardianModel(["allow", "allow"]);
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      const fixture = await createEngineFixture({
        plugins: [ticketsPlugin, evalOAuthPlugin],
      });
      fixture.model.reply(
        calls(startAgent({ task: "TASK-CARD." }), {
          name: "evalOauth_issues",
          arguments: {},
        }),
        call("noReply", {}),
        DONE,
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "TASK-CARD",
        call("tickets_file", {}),
        call("reportBlocked", { missing: "A person." }),
        ...SPARE_STEPS,
      );
      await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(CARD_POST);

      const [link] = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      await fixture.approve(link!);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(CARD_POST);
      expect(
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([undefined, [ticketRef]]);
    });

    it("posts the cards of two children whose results start one Turn, oldest result first", async () => {
      mockGuardianModel(["allow", "allow", "allow", "allow"]);
      const fixture = await createEngineFixture({ plugins: [ticketsPlugin] });
      const slow = heldReply(call("tickets_file", { key: "TICKET-2" }));
      fixture.model.reply(
        calls(
          startAgent({ task: "TASK-FAST." }),
          startAgent({ task: "TASK-SLOW." }),
        ),
        "Started.",
        DONE,
        ...SPARE_STEPS,
      );
      const blocked = call("reportBlocked", { missing: "A person." });
      fixture.model.replyIn(
        "TASK-FAST",
        call("tickets_file", {}),
        blocked,
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("TASK-SLOW", slow.step, blocked, ...SPARE_STEPS);
      const root = fixture.threadId(THREAD_TS);
      const released = vi
        .waitFor(
          async () => {
            expect(
              (await fixture.events(root)).map(({ type }) => type),
            ).toContain("subagent_ended");
          },
          { timeout: 10_000 },
        )
        .then(() => slow.release());
      await fixture.mention({ text: "File the tickets.", ts: THREAD_TS });
      await fixture.drain();
      await released;
      await fixture.advanceTime((2 * DEFAULT_EVENT_WAIT_MS) / 1000);
      await fixture.drain();

      expect(replyCardRefs(await fixture.events(root))).toEqual([
        undefined,
        [ticketRef, { ...ticketRef, key: "TICKET-2" }],
      ]);
    });
  });

  describe("agent-teams:spawn-thread-card", () => {
    it("posts a started Thread's card with the next reply, and no card for a Task", async () => {
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({
        dashboardUrl: DASHBOARD_URL,
      });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            startAgent({
              kind: "thread",
              task: "Own TASK-THREAD.",
              title: "Rollout plan",
            }),
            startAgent({ task: "Check TASK-BACKGROUND.", title: "Checks" }),
          ],
        },
        "Started.",
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("TASK-THREAD", "Owned.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-BACKGROUND", "Checked.", ...SPARE_STEPS);
      await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
      await fixture.drain();

      const [thread, task] = rootResults(fixture.model.agentPrompts(), 1).map(
        (text) => JSON.parse(text),
      );
      expect(task).not.toHaveProperty("objectCards");
      const threadUrl = `${DASHBOARD_URL}/conversations/${encodeURIComponent(thread.thread_id)}`;
      expect(thread).toMatchObject({
        url: threadUrl,
        objectCards: [{ objectType: "conversation", url: threadUrl }],
      });
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        `Started.\n\nThread\n<${threadUrl}|Rollout plan>\nRollout plan`,
      ]);
      expect(lastPostEntities()).toEqual([
        expect.objectContaining({ url: threadUrl }),
      ]);
      expect(
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([
        [{ kind: "object", plugin: "junior", key: thread.thread_id }],
      ]);
    });
  });

  describe("tools-guardian:after-mcp-tool-cards", () => {
    it("posts the afterMcpTool hook's card with the next reply", async () => {
      serveTicketsMcp();
      mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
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
        replyCardRefs(await fixture.events(fixture.threadId(THREAD_TS))),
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
      const fixture = await createEngineFixture({ plugins: [failingPlugin] });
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
