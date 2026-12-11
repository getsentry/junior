// What an Automation run's answer does to the run, on both Turn engines:
// a `reply` or a `noReply` completes it, a `reportBlocked` blocks it, its
// post names the Automation, its post's thread continues the run, it
// cannot change Automations, and a skill-mode run loads only its skill.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { MISSING_ANSWER_REMINDER } from "@/chat/turn-answer";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { executeTool, toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { queueSlackApiError } from "../../msw/handlers/slack-api";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_MESSAGE_TS,
} from "../../fixtures/slack/factories/ids";
import { ticketRef, ticketsPlugin } from "../../fixtures/tickets-plugin";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const OTHER_CHANNEL_ID = "C0OTHER";

const testApp = useAppContext();

const ASK_POST = {
  text: "",
  toolCalls: [
    {
      name: "askUserQuestion",
      arguments: {
        questions: [
          {
            question: "Post it?",
            header: "Post",
            options: [
              { label: "Yes", description: "Post." },
              { label: "No", description: "Skip." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY = { text: "", toolCalls: [{ name: "noReply", arguments: {} }] };

// A Scheduled automation comes due and its run ends. The next heartbeat
// records the settled dispatch on the run. Returns the Automation's id.
async function runToEnd(fixture: Fixture): Promise<string> {
  const automationId = await fixture.scheduledRunDue("Post the weekly digest.");
  await fixture.drain();
  await fixture.heartbeat();
  await fixture.drain();
  return automationId;
}

const withObjectCards = z.object({
  meta: z.object({ objectCards: z.unknown() }),
});

// Each assistant Message in the history of each of its runs.
async function runReplyMessages(fixture: Fixture, automationId: string) {
  const conversations = await fixture.automationRunConversations(automationId);
  const events = (
    await Promise.all(conversations.map((id) => fixture.events(id)))
  ).flat();
  return events.flatMap((event) =>
    event.type === "message" && event.payload["role"] === "assistant"
      ? [event.payload]
      : [],
  );
}

// The text of each assistant Message in the history of each of its runs.
async function runReplies(fixture: Fixture, automationId: string) {
  return (await runReplyMessages(fixture, automationId)).map(
    (message) => message["text"],
  );
}

describe.each(ENGINES)(
  "Automation runs on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-run-reply-completes", () => {
      it("completes a run that answers with `reply`, with its post as the result", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The weekly digest." } },
          ],
        });

        const automationId = await runToEnd(fixture);

        expect(fixture.slackMessages()).toEqual([
          {
            channel: TEST_CHANNEL_ID,
            text: expect.stringMatching(/^The weekly digest\./),
          },
        ]);
        expect(await fixture.automationRuns(automationId)).toEqual([
          {
            status: "completed",
            resultMessageTs: expect.any(String),
            errorMessage: null,
          },
        ]);
        // The dispatch settles once the run's answer is sent, with no retry.
        expect(fixture.coreQueueRetries()).toBe(0);
      });
    });

    describe("product-features:auto-run-attribution-footer", () => {
      describe("delivery:slack-reply-dispatch-attribution", () => {
        it("names the Automation in the footer and fallback text of its post", async () => {
          const fixture = await createEngineFixture({ engine });
          fixture.model.reply({
            text: "",
            toolCalls: [
              { name: "reply", arguments: { text: "The weekly digest." } },
            ],
          });

          await runToEnd(fixture);

          const [post] = slackApiOutbox.messages();
          expect(post?.params).toMatchObject({
            text: expect.stringMatching(/^The weekly digest\.\n\nAutomation/),
            blocks: expect.arrayContaining([
              {
                type: "context",
                elements: expect.arrayContaining([
                  {
                    type: "plain_text",
                    text: expect.stringMatching(/^Automation/),
                  },
                ]),
              },
            ]),
          });
        });
      });
    });

    describe("product-features:auto-run-dispatch-starts-run-conversation", () => {
      describe("delivery:slack-thread-claim-on-new-thread", () => {
        describe("intake:automation-run-owns-its-thread", () => {
          it("takes a reply in the run's new thread into the run's Conversation", async () => {
            const fixture = await createEngineFixture({ engine });
            fixture.model.reply(
              {
                text: "",
                toolCalls: [
                  { name: "reply", arguments: { text: "The weekly digest." } },
                ],
              },
              "Added the numbers.",
            );
            const automationId = await runToEnd(fixture);
            const [runConversationId] =
              await fixture.automationRunConversations(automationId);

            // The run's post starts a thread; the Slack mock gives it this ts.
            fixture.pinSlackTs("digest", TEST_MESSAGE_TS);
            await fixture.mention({
              text: "Can you add the numbers?",
              ts: "question",
              threadTs: "digest",
            });
            await fixture.drain();

            expect(fixture.slackPosts("digest")).toEqual([
              expect.stringMatching(/^Added the numbers\./),
            ]);
            const texts = (await fixture.events(runConversationId!)).flatMap(
              (event) =>
                event.type === "message" ? [String(event.payload["text"])] : [],
            );
            expect(texts).toEqual([
              expect.anything(),
              "The weekly digest.",
              expect.stringContaining("Can you add the numbers?"),
              "Added the numbers.",
            ]);
          });
        });
      });
    });

    describe("intake:automation-run-other-outcome-thread", () => {
      it("answers a reply in the thread of a post outside the run's Destination in its own Conversation there", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              { name: "reply", arguments: { text: "The weekly digest." } },
            ],
          },
          "Yes, the digest is done.",
        );
        const automationId = await fixture.scheduledRunDue(
          "Post the weekly digest.",
          { alsoTo: [TEST_DM_CHANNEL_ID] },
        );
        await fixture.drain();
        const [runConversationId] =
          await fixture.automationRunConversations(automationId);

        // Each post starts a thread; the Slack mock gives both this ts.
        fixture.pinSlackTs("digest", TEST_MESSAGE_TS);
        await fixture.directMessage({
          text: "is it done?",
          ts: "question",
          threadTs: "digest",
        });
        await fixture.drain();

        expect(fixture.slackMessages().at(-1)).toEqual({
          channel: TEST_DM_CHANNEL_ID,
          text: "Yes, the digest is done.",
        });
        expect(fixture.slackPosts("digest")).toEqual([
          "Yes, the digest is done.",
        ]);
        const runTexts = (await fixture.events(runConversationId!)).flatMap(
          (event) =>
            event.type === "message" ? [String(event.payload["text"])] : [],
        );
        expect(runTexts).not.toContainEqual(
          expect.stringContaining("is it done?"),
        );
      });
    });

    describe("product-features:auto-run-without-outcomes-cannot-reply", () => {
      it("refuses the run's reply, so it ends with noReply and posts nothing", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [{ name: "reply", arguments: { text: "It is noon." } }],
          },
          NO_REPLY,
          { text: "" },
        );

        await fixture.scheduledRunDue("Check the current UTC time.", {
          postsNothing: true,
        });
        await fixture.drain();

        expect(fixture.slackMessages()).toEqual([]);
        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        expect(JSON.stringify(prompts[1]!.messages.at(-1))).toContain(
          "This Turn cannot send a `reply`.",
        );
      });
    });

    describe("product-features:auto-run-posts-only-its-outcome", () => {
      describe("intake:automation-dispatch-carries-skill-outcomes-attribution", () => {
        it("posts its reply once to each outcome Destination in order", async () => {
          const fixture = await createEngineFixture({ engine });
          fixture.model.reply({
            text: "",
            toolCalls: [
              { name: "reply", arguments: { text: "The weekly digest." } },
            ],
          });

          await fixture.scheduledRunDue("Post the weekly digest.", {
            alsoTo: [OTHER_CHANNEL_ID],
          });
          await fixture.drain();

          expect(fixture.slackMessages()).toEqual([
            {
              channel: TEST_CHANNEL_ID,
              text: expect.stringMatching(/^The weekly digest\./),
            },
            {
              channel: OTHER_CHANNEL_ID,
              text: expect.stringMatching(/^The weekly digest\./),
            },
          ]);
        });
      });
    });

    describe("delivery:auto-run-outcome-retry-order", () => {
      it("posts its other outcomes while one outcome's post waits for a retry on core, and holds them back on main", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The weekly digest." } },
          ],
        });
        queueSlackApiError("chat.postMessage", { error: "internal_error" });

        await fixture.scheduledRunDue("Post the weekly digest.", {
          alsoTo: [OTHER_CHANNEL_ID],
        });
        await fixture.drain();

        // The failed try comes first on each engine. Main holds the
        // second outcome until the first gets through; core does not.
        expect(
          fixture.slackMessages().map((message) => message.channel),
        ).toEqual(
          engine === "main"
            ? [TEST_CHANNEL_ID, TEST_CHANNEL_ID, OTHER_CHANNEL_ID]
            : [TEST_CHANNEL_ID, OTHER_CHANNEL_ID, TEST_CHANNEL_ID],
        );
      });
    });

    describe("product-features:auto-tools-need-person-turn", () => {
      it("disables the Automation tools in a run and refuses a call", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              executeTool("searchAutomations", () => ({ query: "digest" })),
            ],
          },
          {
            text: "",
            toolCalls: [{ name: "noReply", arguments: {} }],
          },
        );

        await runToEnd(fixture);

        const [first, second] = fixture.model.agentPrompts();
        expect(messageTexts(first!).join("\n")).toContain(
          "- `createAutomation`, `searchAutomations`, `updateAutomation`, `deleteAutomation`, `runAutomationNow`, `listAutomationVersions`, `activateAutomationVersion`: It needs a Turn that a person started.",
        );
        expect(toolResults(second)).toEqual([
          expect.stringContaining("It needs a Turn that a person started."),
        ]);
      });
    });

    describe("model-prompt:missing-answer-reminder", () => {
      it("reminds a run that stops with text once, then fails it with nothing posted or stored", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("The digest is ready.", "Still ready.");

        const automationId = await runToEnd(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        expect(messageTexts(prompts[1]!).join("\n")).toContain(
          MISSING_ANSWER_REMINDER,
        );
        expect(fixture.slackMessages()).toEqual([]);
        expect(await runReplies(fixture, automationId)).toEqual([]);
        expect(await fixture.automationRuns(automationId)).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage: "Automation run ended without an answer.",
          },
        ]);
      });
    });

    describe("model-prompt:gated-turn-answer-required", () => {
      it("keeps a run's text before its `reply` out of Slack and its history", async () => {
        mockGuardianModel(["allow"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        fixture.model.reply(
          { text: "", toolCalls: [{ name: "tickets_file", arguments: {} }] },
          "Draft digest.",
          {
            text: "",
            toolCalls: [
              { name: "reply", arguments: { text: "The weekly digest." } },
            ],
          },
        );

        const automationId = await runToEnd(fixture);

        expect(fixture.slackMessages()).toEqual([
          {
            channel: TEST_CHANNEL_ID,
            text: expect.stringMatching(/^The weekly digest\./),
          },
        ]);
        // The `reply` keeps the cards of the whole run, as main's
        // (chat/providers/slack/turn.ts:836).
        const replies = await runReplyMessages(fixture, automationId);
        expect(
          replies.map((message) => ({
            text: message["text"],
            cards: withObjectCards.safeParse(message).data?.meta.objectCards,
          })),
        ).toEqual([{ text: "The weekly digest.", cards: [ticketRef] }]);
      });
    });

    describe("product-features:auto-run-noreply-completes", () => {
      it("completes a run that answers with `noReply`, with no post", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          toolCalls: [{ name: "noReply", arguments: {} }],
        });

        const automationId = await runToEnd(fixture);

        expect(fixture.slackMessages()).toEqual([]);
        expect(await fixture.automationRuns(automationId)).toEqual([
          { status: "completed", resultMessageTs: null, errorMessage: null },
        ]);
      });
    });

    describe("product-features:auto-skill-run", () => {
      const skill = {
        name: "manual-digest",
        description: "Post the manual digest.",
        body: "DIGEST-BODY steps.",
        disableModelInvocation: true,
      };
      const loadSkill = {
        text: "",
        toolCalls: [
          { name: "loadSkill", arguments: { skill_name: "manual-digest" } },
        ],
      };
      const replyDigest = {
        text: "",
        toolCalls: [{ name: "reply", arguments: { text: "The digest." } }],
      };

      it("loads the manual-only skill that its run names, which an instruction run cannot load", async () => {
        const fixture = await createEngineFixture({ engine, skills: [skill] });
        fixture.model.reply(loadSkill, replyDigest, replyDigest);

        const instructionId = await fixture.scheduledRunDue("Post the digest.");
        await fixture.drain();
        const skillId = await fixture.scheduledRunDue({
          kind: "skill",
          skill: "manual-digest",
          context: "Only cover getsentry/junior.",
        });
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(toolResults(prompts[1])).toEqual([
          expect.stringMatching(/^Unknown skill: manual-digest\./),
        ]);
        // The run's skill follows its task, with no `loadSkill` step.
        const texts = messageTexts(prompts[2]!);
        expect(texts.at(-2)).toContain(
          "Run the $manual-digest skill. The instructions below add context for this run.\n<instructions>Only cover getsentry/junior.</instructions>",
        );
        expect(texts.at(-1)).toMatch(
          /^<invoked-skill name="manual-digest">\n[\s\S]*\nDIGEST-BODY steps\.\n<\/invoked-skill>$/,
        );
        expect(prompts).toHaveLength(3);
        for (const id of [instructionId, skillId]) {
          expect(await fixture.automationRuns(id)).toEqual([
            expect.objectContaining({ status: "completed" }),
          ]);
        }
      });

      it("blocks the run and its Automation when its skill is no longer installed", async () => {
        const fixture = await createEngineFixture({ engine });
        const reason =
          "The skill removed-digest is no longer installed. Choose another skill or switch to an instruction.";

        const automationId = await fixture.scheduledRunDue({
          kind: "skill",
          skill: "removed-digest",
        });
        await fixture.drain();

        expect(await fixture.automationRuns(automationId)).toEqual([
          { status: "blocked", resultMessageTs: null, errorMessage: reason },
        ]);
        expect(await fixture.automationStatus(automationId)).toBe("blocked");
        expect(fixture.model.agentRequests()).toBe(0);
        expect(fixture.slackMessages()).toEqual([
          {
            channel: expect.stringMatching(/^D/),
            text: expect.stringContaining(reason),
          },
        ]);
      });
    });

    describe("product-features:auto-run-reportblocked-blocks", () => {
      it("blocks a run and its Automation on `reportBlocked`, and tells only the creator", async () => {
        const fixture = await createEngineFixture({ engine });
        const reason = "A GitHub account is not connected.";
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reportBlocked", arguments: { missing: reason } },
          ],
        });

        const automationId = await runToEnd(fixture);

        expect(await fixture.automationRuns(automationId)).toEqual([
          { status: "blocked", resultMessageTs: null, errorMessage: reason },
        ]);
        expect(await fixture.automationStatus(automationId)).toBe("blocked");
        expect(fixture.slackMessages()).toEqual([
          {
            channel: expect.stringMatching(/^D/),
            text: expect.stringContaining(reason),
          },
        ]);
      });
    });

    describe("product-features:auto-run-blocked-pauses-and-tells-creator", () => {
      it("adds one Automation alert to the creator's Inbox and posts nothing to the Destination", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Hi.");
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        const reason = "A GitHub account is not connected.";
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reportBlocked", arguments: { missing: reason } },
          ],
        });

        const automationId = await runToEnd(fixture);
        await fixture.heartbeat();
        await fixture.drain();

        expect(await fixture.automationStatus(automationId)).toBe("blocked");
        // One DM to the creator, also after another heartbeat, and nothing
        // in the Automation's channel.
        expect(fixture.slackMessages().slice(1)).toEqual([
          {
            channel: expect.stringMatching(/^D/),
            text: expect.stringContaining(reason),
          },
        ]);
        expect(
          await testApp().sql.db().select().from(juniorInboxItems),
        ).toEqual([
          expect.objectContaining({
            kind: "action",
            status: "open",
            ownerKind: "automation",
            subjectKind: "automation",
            body: `Blocked: ${reason} Fix the problem, then resume it.`,
          }),
        ]);
      });
    });

    describe("product-features:inbox-automation-run-asks-creator", () => {
      it("asks the creator and completes the run, with the item on the run's Conversation", async () => {
        const fixture = await createEngineFixture({ engine });
        // A mention gives the creator a User, so a default assignee has one.
        fixture.model.reply("Hi.");
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        fixture.model.reply(ASK_POST, NO_REPLY);

        const automationId = await runToEnd(fixture);

        const [conversationId] =
          await fixture.automationRunConversations(automationId);
        expect(await fixture.automationRuns(automationId)).toEqual([
          expect.objectContaining({ status: "completed" }),
        ]);
        expect(
          JSON.parse(String(toolResults(fixture.model.agentPrompts()[2])[0])),
        ).toMatchObject({
          awaits_answer: true,
          item: {
            status: "open",
            assignees: ["testuser@example.com"],
            conversation_ids: [conversationId],
          },
        });
      });
    });

    describe("product-features:auto-delete-dismisses-run-items", () => {
      it("dismisses the open item of a running run when its Automation is deleted", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Hi.");
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        const running = heldReply(NO_REPLY);
        fixture.model.reply(ASK_POST, running.step);

        const automationId = await fixture.scheduledRunDue("Post the digest.");
        await running.requested;
        await fixture.dashboardRequest(
          "testuser@example.com",
          `/api/automations/${automationId}`,
          { method: "DELETE" },
        );
        const items = await testApp().sql.db().select().from(juniorInboxItems);
        running.release();
        await fixture.drain();

        expect(items).toEqual([
          expect.objectContaining({
            status: "dismissed",
            closeReason: "Automation deleted",
          }),
        ]);
      });
    });

    describe("product-features:inbox-ask-refused-without-any-assignee", () => {
      it("refuses an ask in a run whose creator has no User", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ASK_POST, NO_REPLY);

        await runToEnd(fixture);

        expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
          "Only people answer questions, and this Turn has nobody to ask: it has no person, and no Automation creator or Participant has a User. Reply in text instead.",
        ]);
        expect(
          await testApp().sql.db().select().from(juniorInboxItems),
        ).toEqual([]);
      });
    });
  },
);
