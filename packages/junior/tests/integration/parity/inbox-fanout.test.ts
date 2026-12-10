// An Inbox item change on each engine reaches every linked Conversation: a
// failed send to one does not hide it from the others, and a retry sends
// only the missing messages.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { messageTexts, type AgentStep } from "../../fixtures/ai-gateway";
import { executeTool } from "../../fixtures/agent-teams";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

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

/** The messages that tell a Conversation about the answer. */
async function answerMessages(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId)).filter(
    (event) =>
      event.type === "message" &&
      String(event.payload["text"]).includes("answered inbox item"),
  );
}

describe.each(ENGINES)(
  "Inbox fan-out on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("intake:inbox-change-fanout", () => {
      it("tells each linked Conversation of an answer once, also when a send fails and the answer is retried", async () => {
        const fixture = await createEngineFixture({ engine });
        const rootId = fixture.conversationId("root");
        const otherId = fixture.conversationId("other");
        let itemId = "";
        fixture.model.replyIn("OTHER-ASK", "Other done.", "Other saw it.");
        fixture.model.replyIn(
          "Can we ship?",
          ASK,
          NO_REPLY,
          {
            text: "",
            toolCalls: [
              executeTool("updateInboxItem", () => ({
                id: itemId,
                conversation_ids: [otherId],
              })),
            ],
          },
          "Linked.",
          "Shipping.",
        );
        await fixture.mention({ text: "OTHER-ASK", ts: "other" });
        await fixture.mention({ text: "Can we ship?", ts: "root" });
        await fixture.drain();
        const [item] = await testApp()
          .sql.db()
          .select()
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.ownerId, rootId));
        itemId = item!.id;
        // The reply does not answer the question, so the item stays open.
        fixture.model.decide({ item_0: "unrelated" });
        await fixture.mention({
          text: "Link the other thread.",
          ts: "link",
          threadTs: "root",
        });
        await fixture.drain();
        const answer = () =>
          fixture.dashboardRequest(
            "testuser@example.com",
            `/api/inbox-items/${itemId}/actions`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                action: "submit",
                answer: { values: { q1: ["Ship"] } },
              }),
            },
          );

        fixture.failNextWake();
        const failed = await answer().then(
          () => "accepted",
          () => "failed",
        );
        await fixture.drain();
        // The Conversations that have the answer after the failed try.
        const firstTry = [
          (await answerMessages(fixture, rootId)).length,
          (await answerMessages(fixture, otherId)).length,
        ];
        await answer();
        await fixture.drain();

        expect(failed).toBe("failed");
        // The send that did not fail reached its Conversation.
        expect([...firstTry].sort()).toEqual([0, 1]);
        expect(await answerMessages(fixture, rootId)).toHaveLength(1);
        expect(await answerMessages(fixture, otherId)).toHaveLength(1);
        // Each Conversation's next Turn gets the answer once.
        expect(
          fixture.model
            .agentPrompts()
            .filter((prompt) =>
              messageTexts(prompt).some((text) =>
                text.includes("<question-answer"),
              ),
            ),
        ).toHaveLength(2);
      });
    });
  },
);
