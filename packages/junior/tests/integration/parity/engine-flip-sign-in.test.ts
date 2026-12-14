import { eq } from "drizzle-orm";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { threadPendingMessagesReportSchema } from "@/threads/schema/pending-messages";
import { THREAD_WORK_STALE_ENQUEUE_MS } from "@/chat/task-execution/state";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorThreadEvents, juniorTurns } from "@/db/schema";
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

async function startedTurns() {
  const db = testApp().sql.db();
  const started = (
    await db
      .select({ payload: juniorThreadEvents.payload })
      .from(juniorThreadEvents)
      .where(eq(juniorThreadEvents.type, "turn_started"))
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

async function turnEnds(fixture: EngineFixture, conversationId: string) {
  return (await fixture.events(conversationId))
    .filter((event) => event.type === "turn_completed")
    .map((event) => [event.payload["turnId"], event.payload["outcome"]]);
}

async function authorization(fixture: EngineFixture, conversationId: string) {
  const response = await fixture.webRequest(
    `/api/threads/${encodeURIComponent(conversationId)}/queued-messages`,
    { method: "GET" },
  );
  return threadPendingMessagesReportSchema.parse(await response.json())
    .authorization;
}

async function failedWakes(fixture: EngineFixture) {
  await vi.waitFor(() => {
    if (fixture.wakesRetriedByQueue() === 0) throw new Error("No failed wake");
  });
  return fixture.wakesRetriedByQueue();
}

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
        const failures =
          engine === "main"
            ? await failedWakes(fixture)
            : await fixture.drain().then(
                () => 0,
                (error: AggregateError) => error.errors.length,
              );
        expect(failures).toBeGreaterThan(0);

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

        await fault.release();
        await fixture.advanceTime(THREAD_WORK_STALE_ENQUEUE_MS / 1000);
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
