// A deploy that flips `JUNIOR_TURN_ENGINE` leaves the old engine's work
// running, since queue sends stay on the deployment that sent them. The
// Conversation's next input goes to the new engine, which waits until the
// old engine's Turn ends.
import { eq } from "drizzle-orm";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { describe, expect, it, vi } from "vitest";
import { useLogRecords } from "../../fixtures/logging";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorConversationEvents, juniorTurns } from "@/db/schema";
import {
  calls,
  messageAgent,
  PERSON_TEXT,
  promptWith,
  startAgent,
} from "../../fixtures/agent-teams";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const records = useLogRecords();

// The new engine's warning that it waits on the old one.
const WAIT_WARNINGS = {
  main: { eventName: "turn.placement.held_for_main", engine: "core" },
  core: { eventName: "conversation.work.nudge.deferred", engine: "main" },
};

const THREAD_TS = "1712345.009100";
const NEXT_TS = "1712345.009200";

const testApp = useAppContext();

// An MCP provider whose first use waits for the person's sign-in.
const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});
const searchBudget = {
  text: "",
  toolCalls: [
    {
      name: "searchMcpTools",
      arguments: { provider: EVAL_MCP_AUTH_PROVIDER, intent: "the budget" },
    },
  ],
};

/** Each Turn that started, and the engine that ran it: core's have a row. */
async function startedTurns() {
  const db = testApp().sql.db();
  const started = (
    await db
      .select({ payload: juniorConversationEvents.payload })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.type, "turn_started"))
  ).map(({ payload }) => String(payload["turnId"]));
  const core = new Set(
    (await db.select({ id: juniorTurns.id }).from(juniorTurns)).map(
      ({ id }) => id,
    ),
  );
  return started.map((turnId) => ({
    turnId,
    engine: core.has(turnId) ? "core" : "main",
  }));
}

describe.each(ENGINES)(
  "one engine per Conversation when the deploy flips from %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:engine-exclusive-across-flip", () => {
      it("starts the new engine's Turn only after the old engine's Turn ends", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first, "NEW-DONE");
        await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        await fixture.settleNewWork(() =>
          fixture.mention({
            text: "NEW-ASK",
            ts: NEXT_TS,
            threadTs: THREAD_TS,
          }),
        );
        // The new engine saw the input and started nothing.
        expect(fixture.model.agentRequests()).toBe(1);
        const waited = WAIT_WARNINGS[engine];
        expect(
          records.filter((record) => record.eventName === waited.eventName),
        ).toContainEqual(
          expect.objectContaining({
            level: "warn",
            attributes: expect.objectContaining({
              "app.turn.engine": waited.engine,
            }),
          }),
        );

        first.release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts().map(messageTexts);
        expect(
          prompts.map((texts) => [
            texts.some((text) => text.includes("OLD-ASK")),
            texts.some((text) => text.includes("NEW-ASK")),
          ]),
        ).toEqual([
          [true, false],
          [true, true],
        ]);
        const lifecycle = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        )
          .map((event) => event.type)
          .filter(
            (type) => type === "turn_started" || type === "turn_completed",
          );
        expect(lifecycle).toEqual([
          "turn_started",
          "turn_completed",
          "turn_started",
          "turn_completed",
        ]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE", "NEW-DONE"]);
      });
    });

    describe("turn-lifecycle:sign-in-wait-across-flip", () => {
      // Main's run fails until core ends main's sign-in wait too.
      it(
        "ends the old engine's sign-in wait at a person's new message, and the new engine answers it",
        { fails: engine === "main" },
        async () => {
          vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
          const fixture = await createEngineFixture({
            engine,
            flippable: true,
            plugins: [budgetPlugin],
          });
          fixture.model.reply(searchBudget, "IT-IS-42");
          const id = await fixture.webMessage({
            text: "/eval-auth Look up the budget.",
          });
          await fixture.drain();
          const authorization = async () =>
            conversationPendingMessagesReportSchema.parse(
              await (
                await fixture.webRequest(
                  `/api/conversations/${encodeURIComponent(id)}/pending-messages`,
                  { method: "GET" },
                )
              ).json(),
            ).authorization;
          expect(await authorization()).toBeTruthy();

          fixture.flipEngine();
          const before = await startedTurns();
          await fixture.webMessage({
            text: "Never mind. What is 17 + 25?",
            conversationId: id,
          });
          await fixture.drain();

          expect(fixture.model.agentRequests()).toBe(2);
          const after = (await startedTurns()).filter(
            (turn) => !before.some((each) => each.turnId === turn.turnId),
          );
          expect(after.map((turn) => turn.engine)).toEqual([
            engine === "core" ? "main" : "core",
          ]);
          // The waiting Turn ends with no reply, as main's own new input ends
          // it, and the new engine's Turn answers.
          const ended = (await fixture.events(id))
            .filter((event) => event.type === "turn_completed")
            .map((event) => [
              event.payload["turnId"],
              event.payload["outcome"],
            ]);
          expect(ended).toEqual([
            [before[0]!.turnId, "cancelled"],
            [after[0]!.turnId, "success"],
          ]);
          expect(await authorization()).toBeFalsy();
        },
      );
    });

    describe("agent-teams:team-across-flip", () => {
      it("sends a team's new tasks, messages and results to the new engine, and starts no old-engine Turn", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const rootStep = heldReply(
          calls(
            messageAgent("first", "MORE-FIRST."),
            startAgent({ task: "TASK-SECOND.", name: "second" }),
          ),
        );
        const firstStep = heldReply("FIRST-DONE");
        fixture.model.replyIn(
          PERSON_TEXT,
          calls(startAgent({ task: "TASK-FIRST.", name: "first" })),
          rootStep.step,
          "Started.",
          ...Array(6).fill("Noted."),
        );
        fixture.model.replyIn("TASK-FIRST", firstStep.step, "FIRST-AGAIN");
        fixture.model.replyIn("TASK-SECOND", "SECOND-DONE");
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await Promise.all([rootStep.requested, firstStep.requested]);

        fixture.flipEngine();
        const before = await startedTurns();
        rootStep.release();
        firstStep.release();
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "MORE-FIRST")).toBeDefined();
        expect(
          promptWith(prompts, "SECOND-DONE\n</agent-result>"),
        ).toBeDefined();
        const after = (await startedTurns()).filter(
          (turn) => !before.some((each) => each.turnId === turn.turnId),
        );
        // The first child's message Turn, the second child's Turn, and the
        // root's Turns for their results.
        expect(after.length).toBeGreaterThanOrEqual(3);
        const newEngine = engine === "core" ? "main" : "core";
        expect(after.map((turn) => turn.engine)).toEqual(
          after.map(() => newEngine),
        );
      });
    });
  },
);
