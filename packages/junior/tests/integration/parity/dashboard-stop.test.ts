// Parity cases for a person's stop from the dashboard, run on both Turn
// engines, and of a stop of a Turn that waits for a sign-in.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { stopConversationTurnResponseSchema } from "@/api/schema/conversation-stop";
import { SLACK_STOP_ACK } from "@/chat/ingress/slack-stop";
import { heldReply } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { failFirstEventInsert } from "../../fixtures/event-insert-fault";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

async function post(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

async function stop(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(`${path}/stop`, {
    method: "POST",
  });
  return stopConversationTurnResponseSchema.parse(await response.json());
}

async function status(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(path, { method: "GET" });
  return ((await response.json()) as { status: unknown }).status;
}

// An MCP provider that each person signs in to.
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
      arguments: { provider: EVAL_MCP_AUTH_PROVIDER, intent: "budget" },
    },
  ],
};

const THREAD_TS = "1712345.000100";
// The Slack person that the fixture mentions as, in the dashboard.
const SLACK_PERSON_EMAIL = "testuser@example.com";

/** The Conversation's visible messages and Turn rows, in order. */
async function transcript(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId)).flatMap((event) => {
    if (event.type === "message") {
      return [
        `${String(event.payload["role"])}: ${String(event.payload["text"])}`,
      ];
    }
    if (event.type === "turn_started") {
      return ["turn_started"];
    }
    if (event.type === "turn_completed") {
      return [`turn_completed: ${String(event.payload["outcome"])}`];
    }
    return [];
  });
}

/** A new private Conversation whose first Turn waits after one step. */
async function runningConversation(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE", "AFTER-DONE");
  const first = await post(fixture, "/api/conversations", {
    idempotencyKey: "first",
    message: "WEB-FIRST",
    visibility: "private",
  });
  await step.requested;
  return {
    fixture,
    conversationId: first.conversationId,
    path: conversationPath(first.conversationId),
    release: step.release,
  };
}

describe.each(ENGINES)(
  "dashboard stop on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:dashboard-mcp-acp-stop-ends-running-turn", () => {
      it("ends the running Turn at its next step with no reply", async () => {
        const { fixture, conversationId, path, release } =
          await runningConversation(engine);
        const stopped = await stop(fixture, path);
        release();
        await fixture.drain();

        expect(stopped.status).toBe("requested");
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "turn_completed: cancelled",
        ]);
      });
    });

    describe("turn-lifecycle:unstarted-turn-no-rows", () => {
      it("ends a first message that a stop drops before its Turn runs as cancelled", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("NEVER");
        let conversationId = "";
        await fixture.together(async () => {
          const first = await post(fixture, "/api/conversations", {
            idempotencyKey: "first",
            message: "WEB-FIRST",
            visibility: "private",
          });
          conversationId = first.conversationId;
          await stop(fixture, conversationPath(conversationId));
        });
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(0);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "turn_completed: cancelled",
        ]);
      });
      it("still ends that message as cancelled when the stop's first try fails to save it", async () => {
        // Injected fault: the first write of the stopped Turn's rows fails.
        await failFirstEventInsert(testApp().sql, `new.type = 'turn_started'`);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("NEVER");
        let conversationId = "";
        let firstStopFailed = false;
        await fixture.together(async () => {
          const first = await post(fixture, "/api/conversations", {
            idempotencyKey: "first",
            message: "WEB-FIRST",
            visibility: "private",
          });
          conversationId = first.conversationId;
          const path = conversationPath(conversationId);
          await stop(fixture, path).catch(() => {
            firstStopFailed = true;
          });
          // The person stops again after the first stop fails.
          await stop(fixture, path);
        });
        expect(firstStopFailed).toBe(engine === "core");
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(0);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "turn_completed: cancelled",
        ]);
      });
    });

    describe("turn-lifecycle:stop-cutoff-drops-earlier-person-input", () => {
      it("drops all waiting person input, also input sent after the stop time", async () => {
        const { fixture, conversationId, path, release } =
          await runningConversation(engine);
        // The waiting input is sent after the stop's time. A wake that it
        // sends is due by the input's clock, so the drain waits that long.
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2_000 });
        await post(fixture, `${path}/messages`, {
          idempotencyKey: "later",
          message: "WEB-LATER",
        }).finally(() => {
          vi.useRealTimers();
        });
        const stopped = await stop(fixture, path);
        release();
        await fixture.drain();

        expect(stopped.stoppedMessages.map(({ text }) => text)).toEqual([
          "WEB-LATER",
        ]);
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "turn_completed: cancelled",
        ]);
      });
    });

    describe("turn-lifecycle:status-stop-done", () => {
      it("reads stopped until new work ends the stop", async () => {
        const { fixture, path, release } = await runningConversation(engine);
        await stop(fixture, path);
        release();
        await fixture.drain();
        const afterStop = await status(fixture, path);
        await post(fixture, `${path}/messages`, {
          idempotencyKey: "again",
          message: "WEB-AGAIN",
        });
        await fixture.drain();

        expect(afterStop).toBe("stopped");
        expect(await status(fixture, path)).toBe("done");
      });
    });

    describe("turn-lifecycle:stop-partial-failure-keeps-input", () => {
      // A stop that fails part way leaves the person's message to run.
      // Core cancels in the stop's own commit, so its failure changes
      // nothing, as a failed stop leaves main's message pending.
      it("runs a waiting message when the stop fails before it cancels", async () => {
        // Injected fault: the stop's cancel fails. Core writes the stopped
        // Turn's rows in it, and main its own stop of the queued work.
        if (engine === "core") {
          await failFirstEventInsert(
            testApp().sql,
            `new.type = 'turn_started'`,
          );
        }
        const fixture = await createEngineFixture({ engine });
        let failWrites = false;
        const set = fixture.state.set.bind(fixture.state);
        vi.spyOn(fixture.state, "set").mockImplementation(
          async (key, value, ttlMs) => {
            if (failWrites) throw new Error("state unavailable");
            return set(key, value, ttlMs);
          },
        );
        fixture.model.reply("FIRST-DONE");
        let conversationId = "";
        let stopError = "";
        // Placement waits until the stop returns, so the message waits at
        // the stop, and the drain then places it after the failed stop.
        await fixture.together(async () => {
          const first = await post(fixture, "/api/conversations", {
            idempotencyKey: "first",
            message: "WEB-FIRST",
            visibility: "private",
          });
          conversationId = first.conversationId;
          failWrites = engine === "main";
          await fixture
            .webRequest(`${conversationPath(conversationId)}/stop`, {
              method: "POST",
            })
            .catch((error: unknown) => {
              stopError = String(error);
            });
          failWrites = false;
        });
        await fixture.drain();

        expect(stopError).toContain("returned 500");
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "assistant: FIRST-DONE",
          "turn_completed: success",
        ]);
      });
    });

    describe("turn-lifecycle:stop-retry-after-save-returns-input", () => {
      it("gives the stopped message back to a retry of a stop that failed after it saved", async () => {
        const { fixture, conversationId, path, release } =
          await runningConversation(engine);
        await post(fixture, `${path}/messages`, {
          idempotencyKey: "later",
          message: "WEB-LATER",
        });
        // Injected fault: the stop's first lock of the Conversation's state
        // fails, after core's cut commits and before main's stop runs.
        const mutationLock = `junior:conversation:v2:mutation:${conversationId}`;
        let failLock = true;
        const acquireLock = fixture.state.acquireLock.bind(fixture.state);
        vi.spyOn(fixture.state, "acquireLock").mockImplementation(
          async (key, ttlMs) => {
            if (failLock && key === mutationLock) {
              failLock = false;
              throw new Error("state unavailable");
            }
            return acquireLock(key, ttlMs);
          },
        );
        let stopError = "";
        await stop(fixture, path).catch((error: unknown) => {
          stopError = String(error);
        });
        const retried = await stop(fixture, path);
        release();
        await fixture.drain();

        expect(failLock).toBe(false);
        expect(stopError).toContain("returned 500");
        expect(retried.stoppedMessages.map(({ text }) => text)).toEqual([
          "WEB-LATER",
        ]);
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "turn_completed: cancelled",
        ]);
      });
    });

    describe("turn-lifecycle:stop-sign-in-wait-no-work", () => {
      beforeEach(() => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
      });

      it("reports no work for a dashboard stop of a Turn that waits for a sign-in, and ends the wait", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget);
        const { conversationId } = await post(fixture, "/api/conversations", {
          idempotencyKey: "sign-in-ask",
          message: `/eval-auth Look up the budget.`,
          visibility: "private",
        });
        await fixture.drain();
        const path = conversationPath(conversationId);
        const authorization = async () =>
          conversationPendingMessagesReportSchema.parse(
            await (
              await fixture.webRequest(`${path}/pending-messages`, {})
            ).json(),
          ).authorization;
        expect(await authorization()).toBeTruthy();

        const stopped = await stop(fixture, path);
        await fixture.drain();

        expect(stopped.status).toBe("no_work");
        expect(await status(fixture, path)).toBe("stopped");
        expect(await authorization()).toBeFalsy();
      });

      it("posts no stop reply for Slack's stop button while a Turn waits for a sign-in, and ends the wait", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [budgetPlugin],
        });
        fixture.model.reply(searchBudget);
        await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
        await fixture.drain();

        await fixture.stopButton({
          eventTs: "1712345.000150",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain(SLACK_STOP_ACK);
        const response = await fixture.dashboardRequest(
          SLACK_PERSON_EMAIL,
          conversationPath(fixture.conversationId(THREAD_TS)),
        );
        expect(((await response.json()) as { status: unknown }).status).toBe(
          "stopped",
        );
      });
    });
  },
);
