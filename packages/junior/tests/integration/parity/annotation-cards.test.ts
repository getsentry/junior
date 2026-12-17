import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { juniorThreadAnnotations } from "@/db/schema";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";
import {
  objectLinks,
  ticket,
  ticketRef,
  WRITES,
} from "../../fixtures/tickets-plugin";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const OTHER_USER_ID = "U0OTHER";

const testApp = useAppContext();

const lookedUp = () => ({
  objectAnnotations: [{ ...ticket, action: "changed" as const }],
});

const ticketWritesPlugin = defineJuniorPlugin({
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
      edit: definePluginTool({
        exposure: "direct",
        annotations: WRITES,
        outputSchema: pluginToolOutputSchema,
        description: "Edit a ticket.",
        inputSchema: z.object({}),
        execute: () => ({
          objectAnnotations: [{ ...ticket, action: "changed" as const }],
        }),
      }),
      read: definePluginTool({
        exposure: "direct",
        annotations: { ...WRITES, readOnlyHint: true },
        outputSchema: pluginToolOutputSchema,
        description: "Read a ticket.",
        inputSchema: z.object({}),
        execute: lookedUp,
      }),
    }),
  },
});

const ticketCall = (name: string) => ({
  text: "",
  toolCalls: [{ name: `tickets_${name}`, arguments: {} }],
});

function firstResultText(prompt: AgentPrompt | undefined): string {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return "";
  const block = last.content.find((part) => part["type"] === "tool_result");
  return String(block?.["content"]);
}

const withObjectCards = z.object({
  meta: z.object({ objectCards: z.unknown() }),
});

function ticketsPlugin(canView: boolean) {
  const reads: string[] = [];
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "tickets",
      displayName: "Tickets",
      description: "Ticket test tools",
    },
    objectLinks: [
      {
        objectTypes: ["task"],
        filters: [{ host: "tickets.example.test", pathPattern: "/*" }],
        canView: async (ctx) => {
          reads.push(ctx.viewer.email);
          return canView;
        },
        label: () => "TICKET-1",
        resolve: async () => ({
          ...ticket,
          title: "Rerun filestore (read)",
          label: "TICKET-1",
          status: "open",
        }),
      },
    ],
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
  return { plugin, reads };
}

const withEntities = z.object({
  entities: z.array(
    z.object({
      entity_payload: z.object({
        attributes: z.object({
          title: z.object({ text: z.string() }),
          display_id: z.string().optional(),
        }),
      }),
    }),
  ),
});

function lastPostCards() {
  return withEntities
    .parse(slackApiOutbox.messages().at(-1)?.params["metadata"])
    .entities.map(({ entity_payload }) => ({
      title: entity_payload.attributes.title.text,
      label: entity_payload.attributes.display_id,
    }));
}

describe.each(ENGINES)(
  "Annotation cards on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:annotation-saved-from-write-tool", () => {
      it("saves one pointer per object from writes, refuses a read's, and adds no card to a later reply", async () => {
        mockGuardianModel(["allow", "allow", "allow"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketWritesPlugin],
        });
        const later = (ts: string) =>
          fixture.mention({ text: "Any news?", ts, threadTs: THREAD_TS });
        fixture.model.reply(
          ticketCall("file"),
          ticketCall("read"),
          ticketCall("edit"),
          "Filed.",
        );
        await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
        await fixture.drain();
        fixture.model.reply(ticketCall("edit"), {
          text: "",
          toolCalls: [{ name: "noReply", arguments: {} }],
        });
        await later("1712345.000200");
        await fixture.drain();
        fixture.model.reply("Nothing new.");
        await later("1712345.000300");
        await fixture.drain();

        const threadId = fixture.threadId(THREAD_TS);
        expect(firstResultText(fixture.model.agentPrompts()[2])).toContain(
          "Read-only tickets tool returned objectAnnotations",
        );
        const rows = await testApp()
          .sql.db()
          .select()
          .from(juniorThreadAnnotations)
          .where(eq(juniorThreadAnnotations.threadId, threadId));
        expect(rows).toMatchObject([
          {
            plugin: "tickets",
            key: ticket.key,
            action: "created",
            title: ticket.title,
            url: ticket.url,
          },
        ]);
        expect(JSON.stringify(rows)).not.toMatch(/"open"|"status"|"label"/);
        const replies = (await fixture.events(threadId)).flatMap((event) =>
          event.type === "message" && event.payload["role"] === "assistant"
            ? [withObjectCards.safeParse(event.payload).data?.meta.objectCards]
            : [],
        );
        expect(replies).toEqual([[ticketRef], undefined]);
      });
    });

    describe("product-features:annotation-quiet-turn-posts-created-cards", () => {
      it("posts a quiet Turn's note with the cards of objects it created, and keeps other quiet Turns silent", async () => {
        mockGuardianModel(["allow", "allow"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketWritesPlugin],
        });
        const quietly = (note: string) => ({
          text: "",
          toolCalls: [{ name: "noReply", arguments: { note } }],
        });
        fixture.model.reply(ticketCall("file"), quietly("I filed TICKET-1."));
        await fixture.mention({ text: "File the ticket.", ts: THREAD_TS });
        await fixture.drain();

        expect(slackApiOutbox.messages()).toHaveLength(1);
        expect(slackApiOutbox.messages()[0]?.params["text"]).toContain(
          "I filed TICKET-1.",
        );
        expect(lastPostCards()).toEqual([
          { title: ticket.title, label: "TICKET-1" },
        ]);

        fixture.model.reply(ticketCall("edit"), quietly("I edited TICKET-1."));
        await fixture.mention({
          text: "Fix the ticket title.",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(slackApiOutbox.messages()).toHaveLength(1);
        const replies = (
          await fixture.events(fixture.threadId(THREAD_TS))
        ).flatMap((event) =>
          event.type === "message" && event.payload["role"] === "assistant"
            ? [withObjectCards.safeParse(event.payload).data?.meta.objectCards]
            : [],
        );
        expect(replies).toEqual([[ticketRef]]);
      });
    });

    describe("product-features:annotation-slack-card-reads-with-starter-access", () => {
      async function otherPersonFilesTicket(canView: boolean) {
        mockGuardianModel(["allow"]);
        mswServer.use(
          http.get("https://slack.com/api/users.info", ({ request }) => {
            const user = new URL(request.url).searchParams.get("user")!;
            return HttpResponse.json(
              usersInfoOk({
                userId: user,
                email: `${user.toLowerCase()}@example.com`,
              }),
            );
          }),
        );
        const tickets = ticketsPlugin(canView);
        const fixture = await createEngineFixture({
          engine,
          plugins: [tickets.plugin],
        });
        await fixture.linkSlackUser();
        fixture.model.reply(
          "Hi.",
          {
            text: "",
            toolCalls: [{ name: "tickets_file", arguments: {} }],
          },
          "Filed.",
        );
        await fixture.mention({ text: "Hello.", ts: THREAD_TS });
        await fixture.drain();
        await fixture.slackEvent({
          type: "app_mention",
          channel: TEST_CHANNEL_ID,
          user: OTHER_USER_ID,
          text: `<@${TEST_BOT_USER_ID}> File the ticket.`,
          ts: fixture.slackTs("1712345.000200"),
          event_ts: fixture.slackTs("1712345.000200"),
          thread_ts: fixture.slackTs(THREAD_TS),
        });
        await fixture.drain();
        return { fixture, reads: tickets.reads };
      }

      it("reads the card once as the person who started the Conversation", async () => {
        const { reads } = await otherPersonFilesTicket(true);

        expect(reads).toEqual(["alice@example.com"]);
        expect(lastPostCards()).toEqual([
          { title: "Rerun filestore (read)", label: "TICKET-1" },
        ]);
      });

      it("posts only the saved title, label, and link when it cannot read the card", async () => {
        const { reads } = await otherPersonFilesTicket(false);

        expect(reads).toEqual(["alice@example.com"]);
        expect(lastPostCards()).toEqual([
          { title: ticket.title, label: "TICKET-1" },
        ]);
      });
    });
  },
);
