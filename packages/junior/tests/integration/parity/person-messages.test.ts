// The visible Message that a person's input stores, which the dashboard
// reads for its author, Source and mention, on each engine.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function personMessage(fixture: Fixture, conversationId: string) {
  const rows = (await fixture.events(conversationId)).filter(
    ({ type, payload }) => type === "message" && payload["role"] === "user",
  );
  return rows.map(({ payload }) => payload["meta"]);
}

describe.each(ENGINES)(
  "person messages on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("delivery:reader-person-message-meta", () => {
      it("records the author, Source and mention of a web message", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("WEB-REPLY");
        const conversationId = await fixture.webMessage({ text: "From web." });
        await fixture.drain();

        expect(await personMessage(fixture, conversationId)).toEqual([
          {
            author: {
              email: "alice@example.com",
              userId: expect.any(String),
              userName: "alice",
            },
            explicitMention: true,
            replied: false,
            source: "web",
            trustedAuthor: true,
          },
        ]);
      });

      it("records the author, Source, ts and mention of Slack messages", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("SECOND", "SECOND-REPLY");
        fixture.model.reply("FIRST-REPLY");
        await fixture.mention({ text: "FIRST", ts: "root" });
        await fixture.drain();
        await fixture.mention({ text: "SECOND", ts: "next", threadTs: "root" });
        await fixture.drain();

        const slackMeta = (ts: string) => ({
          attachmentCount: 0,
          author: {
            fullName: "Test User",
            isBot: false,
            userId: "U0TEST",
            userName: "testuser",
          },
          explicitMention: true,
          imagesHydrated: true,
          slackFileIds: [],
          slackTs: fixture.slackTs(ts),
          source: "slack",
          trustedAuthor: true,
        });
        expect(
          await personMessage(fixture, fixture.conversationId("root")),
        ).toEqual([slackMeta("root"), slackMeta("next")]);
      });

      it("records the Inbox item change of a Slack card's answer", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              {
                name: "askUserQuestion",
                arguments: {
                  questions: [
                    {
                      question: "Ship it?",
                      header: "Ship",
                      options: [
                        { label: "Ship", description: "Ship now." },
                        { label: "Hold", description: "Wait a day." },
                      ],
                    },
                  ],
                },
              },
            ],
          },
          "Asked.",
          "Shipping.",
        );
        await fixture.mention({ text: "ASK", ts: "root" });
        await fixture.drain();
        await fixture.pressSlackButton({
          actionId: "junior_review_item:choice:0",
          threadTs: "root",
        });
        await fixture.drain();

        const [, answer] = await personMessage(
          fixture,
          fixture.conversationId("root"),
        );
        expect(answer).toMatchObject({
          reviewItemChanges: [
            { kind: "submitted", reviewItemId: expect.any(String) },
          ],
        });
      });
    });

    describe("model-prompt:web-artifact-comments", () => {
      it("gives the model a web message's artifact comments after its text, and shows them on the message", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("TIGHTENED", "RENAMED");
        const conversationId = await fixture.webMessage({
          text: "Tighten these.",
          artifactComments: {
            artifact: "ingest-latency-x7k2",
            comments: [
              {
                element: "h1",
                text: "Ingest latency",
                source: "artifacts/ingest-latency-x7k2/main.tsx:260",
                comment: "Make this <smaller>.",
              },
              { text: "p95 by region", comment: "Reword this." },
            ],
          },
        });
        await fixture.drain();
        // A message with only comments has no typed text.
        await fixture.webMessage({
          conversationId,
          text: "",
          artifactComments: {
            artifact: "ingest-latency-x7k2",
            comments: [{ text: "Stage 3", comment: "Rename to Ship." }],
          },
        });
        await fixture.drain();

        const [first, second] = fixture.model.agentPrompts().map(messageTexts);
        expect(first!.join("\n")).toContain(
          [
            "Tighten these.",
            "</current-instruction>",
            '<artifact-comments artifact="ingest-latency-x7k2">',
          ].join("\n"),
        );
        expect(first!.join("\n")).toContain(
          [
            '<comment element="h1" source="artifacts/ingest-latency-x7k2/main.tsx:260">',
            "<selected>Ingest latency</selected>",
            "Make this &lt;smaller&gt;.",
            "</comment>",
            "<comment>",
            "<selected>p95 by region</selected>",
            "Reword this.",
            "</comment>",
            "</artifact-comments>",
          ].join("\n"),
        );
        // The comments are the whole input, with no `<current-instruction>`.
        const input = second!.slice(second!.indexOf("TIGHTENED") + 1);
        expect(input.join("\n")).not.toContain("<current-instruction");
        expect(input.join("\n")).toMatch(
          /^<artifact-comments artifact="ingest-latency-x7k2">[^]*Rename to Ship\.\n<\/comment>\n<\/artifact-comments>$/m,
        );

        const page = z
          .object({
            events: z.array(
              z.object({ data: z.looseObject({ type: z.string() }) }),
            ),
          })
          .parse(
            await (
              await fixture.dashboardRequest(
                "alice@example.com",
                `/api/conversations/${conversationId}/events?event=0&limit=50`,
              )
            ).json(),
          );
        const comments = page.events
          .map(({ data }) => data)
          .filter((data) => data.type === "message" && data["role"] === "user")
          .map((data) => data["artifactComments"]);
        expect(comments).toEqual([
          expect.objectContaining({
            comments: [
              expect.objectContaining({ comment: "Make this <smaller>." }),
              expect.objectContaining({ comment: "Reword this." }),
            ],
          }),
          {
            artifact: "ingest-latency-x7k2",
            comments: [{ text: "Stage 3", comment: "Rename to Ship." }],
          },
        ]);
      });
    });
  },
);
