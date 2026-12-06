// A Turn that waits for a sign-in when a deploy flips `JUNIOR_TURN_ENGINE`.
// A person's new input on the new engine ends it, as each engine's own new
// input ends its waiting Turn, and a takeover that fails leaves it as it was.
import { eq } from "drizzle-orm";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { CONVERSATION_WORK_STALE_ENQUEUE_MS } from "@/chat/task-execution/state";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorConversationEvents, juniorTurns } from "@/db/schema";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { failTurnWrites } from "../../fixtures/turn-write-fault";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";
import { mswServer } from "../../msw/server";

const testApp = useAppContext();

type EngineFixture = Awaited<ReturnType<typeof createEngineFixture>>;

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

/** Each Turn end of the Conversation, as `[turnId, outcome]`. */
async function turnEnds(fixture: EngineFixture, conversationId: string) {
  return (await fixture.events(conversationId))
    .filter((event) => event.type === "turn_completed")
    .map((event) => [event.payload["turnId"], event.payload["outcome"]]);
}

/** The dashboard's connect prompt of the Conversation. */
async function authorization(fixture: EngineFixture, conversationId: string) {
  const response = await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}/pending-messages`,
    { method: "GET" },
  );
  return conversationPendingMessagesReportSchema.parse(await response.json())
    .authorization;
}

/** How many core wakes failed, once one has. */
async function failedWakes(fixture: EngineFixture) {
  await vi.waitFor(() => {
    if (fixture.wakesRetriedByQueue() === 0) throw new Error("No failed wake");
  });
  return fixture.wakesRetriedByQueue();
}

/** A dashboard Conversation whose first Turn waits for a sign-in. */
async function waitForSignIn(fixture: EngineFixture) {
  fixture.model.reply(searchBudget, "IT-IS-42");
  const id = await fixture.webMessage({
    text: "/eval-auth Look up the budget.",
  });
  await fixture.drain();
  expect(await authorization(fixture, id)).toBeTruthy();
  return id;
}

describe.each(ENGINES)(
  "a sign-in wait when the deploy flips from %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:sign-in-takeover-rollback", () => {
      it("keeps the old engine's sign-in wait while the new engine's takeover rolls back, then ends it once", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          plugins: [budgetPlugin],
        });
        const id = await waitForSignIn(fixture);
        fixture.flipEngine();
        const [waiting] = await startedTurns();

        // The takeover fails after the new engine ends the wait: core's Turn
        // for the input, or main's end of core's waiting Turn.
        const fault =
          engine === "main"
            ? await failTurnWrites(testApp().sql, "insert", "true")
            : await failTurnWrites(
                testApp().sql,
                "update",
                "new.end_reason = 'superseded'",
              );
        await fixture.webMessage({
          text: "Never mind. What is 17 + 25?",
          conversationId: id,
        });
        // Core's failed wake waits for the queue to deliver it again, and
        // main's failed delivery fails the drain.
        const failures =
          engine === "main"
            ? await failedWakes(fixture)
            : await fixture.drain().then(
                () => 0,
                (error: AggregateError) => error.errors.length,
              );
        expect(failures).toBeGreaterThan(0);

        // The old engine's Turn still waits, with its connect prompt.
        expect(fixture.model.agentRequests()).toBe(1);
        expect(await turnEnds(fixture, id)).toEqual([]);
        expect(await authorization(fixture, id)).toBeTruthy();
        const coreTurns = await testApp()
          .sql.db()
          .select({ state: juniorTurns.state })
          .from(juniorTurns)
          .where(eq(juniorTurns.conversationId, id));
        expect(coreTurns.map((turn) => turn.state)).toEqual(
          engine === "core" ? ["waiting"] : [],
        );

        // The heartbeat finds main's work that waits, and core's queue
        // delivers its failed wake again.
        await fault.release();
        await fixture.advanceTime(CONVERSATION_WORK_STALE_ENQUEUE_MS / 1000);
        await fixture.heartbeat();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        const [answered] = (await startedTurns()).filter(
          (turn) => turn.turnId !== waiting!.turnId,
        );
        expect(answered?.engine).toBe(engine === "core" ? "main" : "core");
        expect(await turnEnds(fixture, id)).toEqual([
          [waiting!.turnId, "cancelled"],
          [answered!.turnId, "success"],
        ]);
        expect(await authorization(fixture, id)).toBeFalsy();
      });

      // Only main's takeover sends core's Turn ends from main's lease write.
      it.runIf(engine === "core")(
        "answers on the new engine when the end of the old engine's wait fails to send, and sends it later",
        async () => {
          vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
          const fixture = await createEngineFixture({
            engine,
            flippable: true,
            plugins: [budgetPlugin],
          });
          const id = await waitForSignIn(fixture);
          fixture.flipEngine();
          const [waiting] = await startedTurns();

          // Injected fault: core's queue refuses the next Turn-ended send.
          mswServer.use(
            http.post(
              new RegExp(`/api/v3/topic/${TURN_ENDED_TOPIC}$`),
              () => new HttpResponse(null, { status: 400 }),
              { once: true },
            ),
          );
          fixture.model.reply("IT-IS-42");
          await fixture.webMessage({
            text: "Never mind. What is 17 + 25?",
            conversationId: id,
          });
          await fixture.drain();

          const [answered] = (await startedTurns()).filter(
            (turn) => turn.turnId !== waiting!.turnId,
          );
          expect(answered?.engine).toBe("main");
          expect(await turnEnds(fixture, id)).toEqual([
            [answered!.turnId, "success"],
          ]);

          // The next Turn on core sends the ends that no call sent.
          fixture.flipEngine();
          fixture.model.reply("IT-IS-43");
          await fixture.webMessage({
            text: "And 18 + 25?",
            conversationId: id,
          });
          await fixture.drain();

          expect(fixture.model.agentRequests()).toBe(3);
          expect(await turnEnds(fixture, id)).toEqual([
            [answered!.turnId, "success"],
            [waiting!.turnId, "cancelled"],
            [expect.any(String), "success"],
          ]);
        },
      );
    });
  },
);
