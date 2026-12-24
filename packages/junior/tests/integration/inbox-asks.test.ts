import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { pauseThreadDelivery } from "@/threads/delivery-pause";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { insertInboxItem } from "@/inbox-items/store";
import { messageTexts, type AgentStep } from "../fixtures/ai-gateway";
import { executeTool, toolResults } from "../fixtures/agent-teams";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";

const testApp = useAppContext();

const QUESTIONS = [
  {
    question: "Ship it?",
    header: "Ship",
    options: [
      { label: "Ship (Recommended)", description: "Ship now." },
      { label: "Hold", description: "Wait a day." },
    ],
  },
];
const ASK: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "askUserQuestion",
      arguments: { questions: QUESTIONS },
    },
  ],
};
const NO_REPLY: AgentStep = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function asked(fixture: Fixture, ...next: Array<AgentStep | string>) {
  fixture.model.reply(ASK, NO_REPLY, ...(next.length ? next : ["Shipping."]));
  await fixture.mention({ text: "Can we ship?", ts: "root" });
  await fixture.drain();
  const threadId = fixture.threadId("root");
  const items = await testApp()
    .sql.db()
    .select()
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.ownerId, threadId));
  return { threadId, items };
}

describe("Inbox asks", { timeout: 120_000 }, () => {
  describe("product-features:inbox-ask-creates-open-action-item", () => {
    describe("product-features:inbox-ask-default-assignees", () => {
      it("adds one open action item for the Turn's person and says no answer exists yet", async () => {
        const fixture = await createEngineFixture();
        const { threadId, items } = await asked(fixture);

        expect(items).toEqual([
          expect.objectContaining({
            kind: "action",
            status: "open",
            ownerKind: "conversation",
            ownerId: threadId,
            assignedToEveryone: false,
          }),
        ]);
        const [result] = toolResults(fixture.model.agentPrompts()[1]);
        expect(JSON.parse(String(result))).toMatchObject({
          awaits_answer: true,
          item: {
            assignees: ["testuser@example.com"],
            thread_ids: [threadId],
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
        const fixture = await createEngineFixture();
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
          const fixture = await createEngineFixture();
          const { threadId, items } = await asked(fixture);

          await fixture.pressSlackButton({
            actionId: "junior_review_item:choice:0",
            threadTs: "root",
          });
          await fixture.drain();

          const [item] = await testApp()
            .sql.db()
            .select()
            .from(juniorInboxItems)
            .where(eq(juniorInboxItems.ownerId, threadId));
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

  describe("intake:slack-card-click-in-shared-channel", () => {
    it("takes a card click as the answer after the channel is shared with another organization", async () => {
      const fixture = await createEngineFixture();
      const { threadId } = await asked(fixture);
      fixture.shareChannelExternally();
      await fixture.mention({
        text: "Still there?",
        ts: "after-share",
        threadTs: "root",
      });
      await fixture.drain();
      expect(fixture.model.agentRequests()).toBe(2);

      await fixture.pressSlackButton({
        actionId: "junior_review_item:choice:0",
        threadTs: "root",
      });
      await fixture.drain();

      const [item] = await testApp()
        .sql.db()
        .select()
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.ownerId, threadId));
      expect(item?.status).toBe("done");
      expect(messageTexts(fixture.model.agentPrompts()[2]!).at(-1)).toContain(
        '"Ship it?"="Ship"',
      );
      expect(fixture.slackPosts("root")).toEqual([
        "Inbox item: Ship it?",
        "Shipping.",
      ]);
    });
  });

  describe("product-features:inbox-typed-reply-answers-question", () => {
    it("closes the item that a typed reply in its thread answers", async () => {
      const fixture = await createEngineFixture();
      let itemId = "";
      const { threadId, items } = await asked(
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
        .where(eq(juniorInboxItems.ownerId, threadId));
      expect(item).toMatchObject({
        status: "done",
        closeReason: "Replied in thread",
        closedByUserId: expect.any(String),
      });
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
          const fixture = await createEngineFixture();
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
          const { threadId, items } = await asked(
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
            .where(eq(juniorInboxItems.ownerId, threadId));
          expect(item).toMatchObject({
            status: "done",
            closeReason: "The pull request merged.",
            closedByUserId: null,
          });
          const closes = [prompts[4], prompts[5]].map((prompt) =>
            JSON.parse(String(toolResults(prompt)[0])),
          );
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

  describe("product-features:inbox-dismiss-records-note-no-turn", () => {
    describe("product-features:inbox-dismiss-note-reaches-next-turn", () => {
      it("closes a dismissed item with no Turn, and tells the next Turn", async () => {
        const fixture = await createEngineFixture();
        const { threadId } = await asked(fixture, "Anything else?");

        await fixture.pressSlackButton({
          actionId: "junior_review_item:dismiss",
          threadTs: "root",
        });
        await fixture.drain();
        const [item] = await testApp()
          .sql.db()
          .select()
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.ownerId, threadId));
        const promptsAfterDismiss = fixture.model.agentPrompts().length;
        await fixture.mention({
          text: "Status?",
          ts: "status",
          threadTs: "root",
        });
        await fixture.drain();

        expect(item?.status).toBe("dismissed");
        expect(promptsAfterDismiss).toBe(2);
        const dismissal = (await fixture.events(threadId)).find(
          (event) =>
            event.type === "message" &&
            String(event.payload["text"]).includes("dismissed inbox item"),
        );
        expect(dismissal?.payload["meta"]).toMatchObject({
          reviewItemChanges: [{ kind: "dismissed", reviewItemId: item?.id }],
        });
        expect(
          messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n"),
        ).toContain(
          `- Test User (testuser@example.com) dismissed inbox item &quot;Ship it?&quot; (${item?.id}). It is closed with no answer. Do not treat it as open.`,
        );
      });
    });
  });

  describe("product-features:inbox-take-everyone-item", () => {
    it("makes the person who takes an Everyone item its only assignee, with no Turn", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Hi.");
      await fixture.mention({ text: "Can we ship?", ts: "root" });
      await fixture.drain();
      const threadId = fixture.threadId("root");
      const asked = await insertInboxItem(testApp(), testApp().sql.db(), {
        owner: { id: threadId, kind: "conversation" },
        assignedToEveryone: true,
        assigneeUserIds: [],
        body: "Ship it now?",
        threadIds: [threadId],
        subject: { id: "everyone-ask", kind: "question" },
        kind: "action",
        nowMs: Date.now(),
        request: {
          fields: [
            {
              id: "decision",
              kind: "choice",
              label: "Decision",
              options: [{ label: "Ship" }, { label: "Wait" }],
            },
          ],
          question: "Can we ship?",
        },
        title: "Can we ship?",
      });
      const prompts = fixture.model.agentPrompts().length;

      const taken = await fixture.dashboardRequest(
        "testuser@example.com",
        `/api/inbox-items/${asked!.id}/actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "take" }),
        },
      );
      await fixture.drain();

      expect(asked?.assignedToEveryone).toBe(true);
      expect(await taken.json()).toMatchObject({
        assignedToEveryone: false,
        assignees: [{ email: "testuser@example.com" }],
        status: "open",
      });
      expect(fixture.model.agentPrompts()).toHaveLength(prompts);
      const take = (await fixture.events(threadId)).find(
        (event) =>
          event.type === "message" &&
          JSON.stringify(event.payload["meta"] ?? {}).includes("taken"),
      );
      expect(take?.payload["meta"]).toMatchObject({
        reviewItemChanges: [{ kind: "taken", reviewItemId: asked?.id }],
      });
    });
  });

  describe("product-features:inbox-no-card-in-detached-thread", () => {
    it("posts no card for an ask in a detached thread", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("I'll ask later.");
      await fixture.mention({ text: "Ask me later.", ts: "root" });
      await fixture.drain();
      const threadId = fixture.threadId("root");
      await pauseThreadDelivery(testApp(), threadId);

      fixture.model.reply(ASK, NO_REPLY);
      await fixture.timerFires({
        threadId,
        intent: "Ask now.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const items = await testApp()
        .sql.db()
        .select()
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.ownerId, threadId));
      expect(items.map((item) => item.status)).toEqual(["open"]);
      expect(fixture.slackPosts("root")).toEqual(["I'll ask later."]);
    });
  });

  describe("product-features:inbox-answer-retry-sends-once", () => {
    it("takes a retried dashboard answer with no second message or Turn", async () => {
      const fixture = await createEngineFixture();
      const { threadId, items } = await asked(fixture, "Shipping.");
      const answer = () =>
        fixture.dashboardRequest(
          "testuser@example.com",
          `/api/inbox-items/${items[0]!.id}/actions`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "submit",
              answer: { values: { q1: ["Ship"] } },
            }),
          },
        );

      const first = await answer();
      await fixture.drain();
      const retry = await answer();
      await fixture.drain();

      expect([first.status, retry.status]).toEqual([200, 200]);
      const answers = (await fixture.events(threadId)).filter(
        (event) =>
          event.type === "message" &&
          JSON.stringify(event.payload["meta"] ?? {}).includes("submitted"),
      );
      expect(answers).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(3);
    });
  });

  describe("api:transcript-questions", () => {
    it("shows the question in the REST transcript, then the answer and who gave it", async () => {
      const fixture = await createEngineFixture();
      const { threadId, items } = await asked(fixture, "Shipping.");
      const itemId = items[0]!.id;
      const messages = async () =>
        (
          (await (
            await fixture.dashboardRequest(
              "testuser@example.com",
              `/api/threads/${encodeURIComponent(threadId)}/messages?limit=50`,
            )
          ).json()) as { messages: Array<Record<string, unknown>> }
        ).messages;
      const question = {
        itemId,
        title: expect.any(String),
        fields: [
          {
            id: "q1",
            label: "Ship",
            question: "Ship it?",
            options: [
              { label: "Ship", description: "Ship now.", recommended: true },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
        status: "open",
      };

      expect(await messages()).toContainEqual(
        expect.objectContaining({
          role: "assistant",
          text: expect.stringContaining("Ship it?\n- Ship\n- Hold"),
          questions: [question],
        }),
      );

      await fixture.dashboardRequest(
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
      await fixture.drain();

      const answered = {
        ...question,
        fields: [{ ...question.fields[0], answers: ["Ship"] }],
        status: "answered",
        answeredBy: "Test User",
      };
      const after = await messages();
      expect(after).toContainEqual(
        expect.objectContaining({ role: "assistant", questions: [answered] }),
      );
      expect(after).toContainEqual(
        expect.objectContaining({
          role: "user",
          questionChange: { kind: "answered", question: answered },
        }),
      );
    });
  });

  describe("intake:inbox-answer-dashboard", () => {
    it("closes the item on a dashboard answer and gives it to the Slack thread's next Turn", async () => {
      const fixture = await createEngineFixture();
      const { threadId, items } = await asked(fixture, "Shipping.");
      const itemId = items[0]!.id;

      await fixture.dashboardRequest(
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
      await fixture.drain();

      const [item] = await testApp()
        .sql.db()
        .select()
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.id, itemId));
      expect(item?.status).toBe("done");
      const answer = (await fixture.events(threadId)).find(
        (event) =>
          event.type === "message" &&
          String(event.payload["text"]).includes("answered inbox item"),
      );
      expect(answer?.payload["meta"]).toMatchObject({
        source: "web",
        reviewItemChanges: [{ kind: "submitted", reviewItemId: itemId }],
      });
      expect(fixture.model.agentPrompts()).toHaveLength(3);
      expect(
        messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n"),
      ).toContain(
        '<question-answer tool_use_id="toolu_parity_1_0">\nAnswered by: Test User (testuser@example.com)\nThe person has answered your questions: "Ship it?"="Ship"',
      );
    });
  });
});
