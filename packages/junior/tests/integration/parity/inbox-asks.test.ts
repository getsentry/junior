// An askUserQuestion in a Slack thread, on both Turn engines: the Inbox item
// and Slack card that it adds, the card click that answers it and continues
// the work, and a later Turn that finds the item and closes it.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { messageTexts, type AgentStep } from "../../fixtures/ai-gateway";
import { executeTool, toolResults } from "../../fixtures/agent-teams";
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
// `next` answers the thread's next Turn.
async function asked(fixture: Fixture, ...next: Array<AgentStep | string>) {
  fixture.model.reply(ASK, NO_REPLY, ...(next.length ? next : ["Shipping."]));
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

  describe("product-features:inbox-typed-reply-answers-question", () => {
    it("closes the item that a typed reply in its thread answers", async () => {
      const fixture = await createEngineFixture({ engine });
      let itemId = "";
      const { conversationId, items } = await asked(
        fixture,
        {
          text: "",
          toolCalls: [
            executeTool("updateInboxItem", () => ({
              id: itemId,
              status: "done",
              reason: "Shipped.",
            })),
          ],
        },
        "Shipping.",
      );
      itemId = items[0]!.id;

      fixture.model.decide({ item_0: "answers" });
      await fixture.mention({
        text: "Ship it.",
        ts: "typed",
        threadTs: "root",
      });
      await fixture.drain();

      const [item] = await testApp()
        .sql.db()
        .select()
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.ownerId, conversationId));
      expect(item).toMatchObject({
        status: "done",
        closeReason: "Replied in thread",
        closedByUserId: expect.any(String),
      });
      // The agent's later close keeps the person's close on record.
      expect(
        JSON.parse(String(toolResults(fixture.model.agentPrompts()[3])[0])),
      ).toMatchObject({
        already_closed: true,
        item: { close_reason: "Replied in thread" },
      });
      expect(fixture.slackPosts("root")).toEqual([
        "Inbox item: Ship it?",
        "Shipping.",
      ]);
    });
  });

  describe("product-features:inbox-search-tool", () => {
    describe("product-features:inbox-update-by-id", () => {
      describe("product-features:inbox-agent-close-with-reason", () => {
        it("finds the open item and closes it once with a reason", async () => {
          const fixture = await createEngineFixture({ engine });
          // The id in a searchInboxItems result; the item closed before
          // for a repeat close.
          const foundId = (prompt: Parameters<typeof toolResults>[0]) =>
            z
              .object({ items: z.array(z.object({ id: z.string() })) })
              .safeParse(JSON.parse(String(toolResults(prompt)[0]))).data
              ?.items[0]?.id;
          const close = executeTool("updateInboxItem", (prompt) => ({
            id: foundId(prompt) ?? closedId,
            status: "done",
            reason: "The pull request merged.",
          }));
          let closedId = "";
          const { conversationId, items } = await asked(
            fixture,
            {
              text: "",
              toolCalls: [executeTool("searchInboxItems", () => ({}))],
            },
            { text: "", toolCalls: [close] },
            { text: "", toolCalls: [close] },
            "Closed it.",
          );
          closedId = items[0]!.id;

          // The reply does not answer the question, so the item stays open.
          fixture.model.decide({ item_0: "unrelated" });
          await fixture.mention({
            text: "It merged, close the question.",
            ts: "merged",
            threadTs: "root",
          });
          await fixture.drain();

          const prompts = fixture.model.agentPrompts();
          expect(foundId(prompts[3])).toBe(closedId);
          const [item] = await testApp()
            .sql.db()
            .select()
            .from(juniorInboxItems)
            .where(eq(juniorInboxItems.ownerId, conversationId));
          expect(item).toMatchObject({
            status: "done",
            closeReason: "The pull request merged.",
            closedByUserId: null,
          });
          const closes = [prompts[4], prompts[5]].map((prompt) =>
            JSON.parse(String(toolResults(prompt)[0])),
          );
          // A repeat of the agent's close changes nothing.
          expect(closes).toEqual([
            {
              item: expect.objectContaining({
                closed_by: "agent",
                close_reason: "The pull request merged.",
              }),
            },
            closes[0],
          ]);
        });
      });
    });
  });
});
