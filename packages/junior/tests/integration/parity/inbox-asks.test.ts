// An askUserQuestion in a Slack thread, on both Turn engines: the Inbox item
// and Slack card that it adds, and the card click that answers it and
// continues the work.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { messageTexts, type AgentStep } from "../../fixtures/ai-gateway";
import { toolResults } from "../../fixtures/agent-teams";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";

const testApp = useAppContext();

const ASK: AgentStep = {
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
              { label: "Ship (Recommended)", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY: AgentStep = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// The person asks in a new thread, and the Turn asks its question and ends.
async function asked(fixture: Fixture) {
  fixture.model.reply(ASK, NO_REPLY, "Shipping.");
  await fixture.mention({ text: "Can we ship?", ts: "root" });
  await fixture.drain();
  const conversationId = fixture.conversationId("root");
  const items = await testApp()
    .sql.db()
    .select()
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.ownerId, conversationId));
  return { conversationId, items };
}

describe.each(ENGINES)("Inbox asks on %s", { timeout: 120_000 }, (engine) => {
  describe("product-features:inbox-ask-creates-open-action-item", () => {
    describe("product-features:inbox-ask-default-assignees", () => {
      it("adds one open action item for the Turn's person and says no answer exists yet", async () => {
        const fixture = await createEngineFixture({ engine });
        const { conversationId, items } = await asked(fixture);

        expect(items).toEqual([
          expect.objectContaining({
            kind: "action",
            status: "open",
            ownerKind: "conversation",
            ownerId: conversationId,
            assignedToEveryone: false,
          }),
        ]);
        const [result] = toolResults(fixture.model.agentPrompts()[1]);
        expect(JSON.parse(String(result))).toMatchObject({
          awaits_answer: true,
          item: {
            assignees: ["testuser@example.com"],
            conversation_ids: [conversationId],
            status: "open",
            visibility: "public",
          },
          next_step: expect.stringMatching(
            /^The questions were sent\. There is no answer yet\./,
          ),
        });
      });
    });
  });

  describe("product-features:inbox-ask-recommended-choice-first", () => {
    describe("product-features:inbox-slack-card-per-linked-thread", () => {
      it("posts one card in the thread with the recommended choice first and primary", async () => {
        const fixture = await createEngineFixture({ engine });
        const { items } = await asked(fixture);

        expect(items[0]?.request).toEqual({
          fields: [
            expect.objectContaining({
              options: [
                { label: "Ship", description: "Ship now.", recommended: true },
                { label: "Hold", description: "Wait a day." },
              ],
            }),
          ],
        });
        const cards = slackApiOutbox
          .messages()
          .filter((call) => call.params["text"] === "Inbox item: Ship it?");
        expect(cards.map((call) => call.params["thread_ts"])).toEqual([
          fixture.slackTs("root"),
        ]);
        const blocks = cards[0]?.params["blocks"] as {
          type: string;
          elements?: { action_id?: string; style?: string }[];
        }[];
        expect(
          blocks
            .find((block) => block.type === "actions")
            ?.elements?.map(({ action_id, style }) => ({ action_id, style })),
        ).toEqual([
          { action_id: "junior_review_item:dismiss", style: undefined },
          { action_id: "junior_review_item:choice:0", style: "primary" },
          { action_id: "junior_review_item:choice:1", style: undefined },
          { action_id: "junior_review_item:answer", style: undefined },
        ]);
      });
    });
  });

  describe("intake:slack-card-answer", () => {
    describe("product-features:inbox-answer-reaches-model-as-question-answer", () => {
      describe("product-features:inbox-answer-resumes-work", () => {
        it("closes the item on a card click and continues the work with the answer", async () => {
          const fixture = await createEngineFixture({ engine });
          const { conversationId, items } = await asked(fixture);

          await fixture.pressSlackButton({
            actionId: "junior_review_item:choice:0",
            threadTs: "root",
          });
          await fixture.drain();

          const [item] = await testApp()
            .sql.db()
            .select()
            .from(juniorInboxItems)
            .where(eq(juniorInboxItems.ownerId, conversationId));
          expect(item?.id).toBe(items[0]?.id);
          expect(item?.status).toBe("done");
          const prompts = fixture.model.agentPrompts();
          expect(prompts).toHaveLength(3);
          const toolUseId = items[0]?.subjectId.split(":").at(-1);
          expect(messageTexts(prompts[2]!).at(-1)).toBe(
            [
              `<question-answer tool_use_id="${toolUseId}">`,
              "Answered by: Test User (testuser@example.com)",
              'The person has answered your questions: "Ship it?"="Ship"',
              "You can now continue with their answers in mind.",
              "</question-answer>",
            ].join("\n"),
          );
          expect(fixture.slackPosts("root")).toEqual([
            "Inbox item: Ship it?",
            "Shipping.",
          ]);
        });
      });
    });
  });
});
