// The object card that a delivered Slack reply posts, on each engine: Junior
// reads it once with the access of the person who started the Conversation,
// and posts only its saved title, label, and link when it cannot read it.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";
import { ticket, WRITES } from "../../fixtures/tickets-plugin";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const OTHER_USER_ID = "U0OTHER";

/** A tickets plugin whose card reads go through `canView`. */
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

/** The title and label of each Work Object of the last post. */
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
    describe("product-features:annotation-slack-card-reads-with-starter-access", () => {
      async function otherPersonFilesTicket(canView: boolean) {
        mockGuardianModel(["allow"]);
        // Each Slack user has their own email, so their own User.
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
        // The test user who starts the thread has a Junior User.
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
        // Another person asks in the thread that the test user started.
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
