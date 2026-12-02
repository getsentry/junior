// Who the automated-Turn limit holds, and who gets its Slack notice: a
// child agent is held with no stop until its parent sends new work, and a
// root whose Delivery is paused gets no notice.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { pauseConversationDelivery } from "@/chat/conversations/delivery-pause";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { juniorConversations } from "@/db/schema";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";

const testApp = useAppContext();

const THREAD_TS = "1712345.000700";
const ROOT_ID = slackConversationId(THREAD_TS);
const MAX_TURNS = 2;
const NOTICE_START = `I paused automatic updates after ${MAX_TURNS} automated turns`;
const SPARE = Array<string>(10).fill("Noted.");

const limitNotices = (events: ConversationEvent[]) =>
  events.filter((event) => event.payload["name"] === "automated_turn_limit");

const sawText = (prompt: AgentPrompt, text: string) =>
  messageTexts(prompt).some((each) => each.includes(text));

async function readHolds(conversationId: string) {
  const [row] = await testApp()
    .sql.db()
    .select({
      stoppedAt: juniorConversations.stoppedAt,
      automatedTurnLimitAt: juniorConversations.automatedTurnLimitAt,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return row;
}

/** A timer of `conversationId` fires, and its Turn runs. */
async function tick(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  conversationId: string,
  intent: string,
) {
  await fixture.timerFires({ conversationId, intent });
  await fixture.advanceTime(EVENT_WAIT_MS / 1000);
  await fixture.drain();
}

/** A root that started one child, which has run its task. */
async function startChild(engine: Engine) {
  // With a limit of 1, the root's Turn for the child's task result holds
  // the root's later updates, so main's real wait for each one runs once.
  const fixture = await createEngineFixture({
    engine,
    limits: { maxConsecutiveAutomatedTurns: 1 },
  });
  fixture.model.reply(
    {
      text: "",
      toolCalls: [
        {
          name: "startAgent",
          arguments: { task: "Watch CI.", name: "watch" },
        },
      ],
    },
    "Started.",
    ...SPARE,
  );
  fixture.model.replyIn("<parent-agent-task>", ...SPARE);
  await fixture.mention({ text: "delegate the watch", ts: THREAD_TS });
  await fixture.drain();
  const [child] = await testApp()
    .sql.db()
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(eq(juniorConversations.parentConversationId, ROOT_ID));
  return { fixture, childId: child!.id };
}

describe.each(ENGINES)(
  "Automated-Turn limit holds on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:automated-turn-limit-stops-child", () => {
      it("holds a child's next Watch Event at the limit, with no stop", async () => {
        const { fixture, childId } = await startChild(engine);

        await tick(fixture, childId, "Check CI.");
        await tick(fixture, childId, "Check CI again.");

        const childPrompts = fixture.model
          .agentPrompts()
          .filter((prompt) => sawText(prompt, "<parent-agent-task>"));
        expect(childPrompts).toHaveLength(2);
        expect(childPrompts.some((p) => sawText(p, "Check CI again."))).toBe(
          false,
        );
        await expect(readHolds(childId)).resolves.toEqual({
          stoppedAt: null,
          automatedTurnLimitAt: expect.any(Date),
        });
        expect(limitNotices(await fixture.events(childId))).toHaveLength(1);
      });

      it("ends a child's hold when its parent sends new work", async () => {
        const { fixture, childId } = await startChild(engine);
        await tick(fixture, childId, "Check CI.");
        await tick(fixture, childId, "Check CI again.");
        fixture.model.replyIn(
          "PERSON-RECHECK",
          {
            text: "",
            toolCalls: [
              {
                name: "messageAgent",
                arguments: { to: "watch", text: "PARENT-RECHECK" },
              },
            ],
          },
          ...SPARE,
        );
        fixture.model.replyIn("PARENT-RECHECK", ...SPARE);

        await fixture.mention({
          text: "PERSON-RECHECK",
          ts: "1712345.000800",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(
          fixture.model
            .agentPrompts()
            .some(
              (prompt) =>
                sawText(prompt, "PARENT-RECHECK") &&
                !sawText(prompt, "PERSON-RECHECK"),
            ),
        ).toBe(true);
        await expect(readHolds(childId)).resolves.toEqual({
          stoppedAt: null,
          automatedTurnLimitAt: null,
        });
      });
    });

    describe("turn-lifecycle:automated-turn-limit-notice-skips", () => {
      it("posts no notice for a root whose Delivery is paused, and still holds", async () => {
        const fixture = await createEngineFixture({
          engine,
          limits: { maxConsecutiveAutomatedTurns: MAX_TURNS },
        });
        fixture.model.reply("Watching the deploy.", ...SPARE);
        await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
        await fixture.drain();
        await pauseConversationDelivery(testApp(), ROOT_ID);

        for (const intent of ["Check it.", "Again.", "Once more."]) {
          await tick(fixture, ROOT_ID, intent);
        }

        expect(fixture.model.agentRequests()).toBe(3);
        expect(
          fixture
            .slackPosts(THREAD_TS)
            .some((post) => post.startsWith(NOTICE_START)),
        ).toBe(false);
        expect(limitNotices(await fixture.events(ROOT_ID))).toHaveLength(1);
      });
    });
  },
);
