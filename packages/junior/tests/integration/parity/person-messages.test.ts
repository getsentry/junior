// The visible Message that a person's input stores, which the dashboard
// reads for its author, Source and mention, on each engine.
import { describe, expect, it } from "vitest";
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
  },
);
