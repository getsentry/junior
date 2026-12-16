import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import {
  mockGuardianAllows,
  mockGuardianModel,
} from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";
const BUDGET = "$150,000";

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

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const searchBudget = call("searchMcpTools", {
  provider: EVAL_MCP_AUTH_PROVIDER,
  intent: "look up the budget",
});
const callBudget = call("callMcpTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});

const lastResult = (prompt: AgentPrompt | undefined) =>
  JSON.stringify(prompt?.messages.at(-1));

async function budgetThread(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    plugins: [budgetPlugin],
  });
  const threadId = fixture.conversationId(THREAD_TS);
  return { fixture, conversationId: threadId };
}

const fireTimers = async (
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
) => {
  await fixture.advanceTime(2);
  await fixture.heartbeat();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

describe.each(ENGINES)(
  "timer credentials on %s",
  { timeout: 60_000 },
  (engine) => {
    beforeEach(() => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    });

    describe("intake:timer-creator-credentials", () => {
      it("reads the provider with the creator's grant when their timer fires", async () => {
        const { fixture } = await budgetThread(engine);
        mockGuardianModel(["allow", "allow", "allow"]);
        fixture.model.reply(
          searchBudget,
          searchBudget,
          callBudget,
          call("watchTimer", {
            after_ms: 1_000,
            intent: "Read the budget again.",
          }),
          DONE,
          callBudget,
          "Read it again.",
        );
        await fixture.mention({ text: "read the budget", ts: THREAD_TS });
        await fixture.drain();
        await fixture.approve(
          slackApiOutbox.authorizationLinks(TEST_USER_ID)[0]!,
        );
        await fixture.drain();

        await fireTimers(fixture);

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(7);
        expect(lastResult(prompts[6])).toContain(BUDGET);
        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Read it again.");
      });

      it("has no grant to read the provider with in a timer that no person set", async () => {
        const { fixture, conversationId } = await budgetThread(engine);
        mockGuardianModel(["allow", "allow"]);
        fixture.model.reply(
          searchBudget,
          searchBudget,
          callBudget,
          DONE,
          searchBudget,
          "Could not read it.",
        );
        await fixture.mention({ text: "read the budget", ts: THREAD_TS });
        await fixture.drain();
        await fixture.approve(
          slackApiOutbox.authorizationLinks(TEST_USER_ID)[0]!,
        );
        await fixture.drain();

        await fixture.timerFires({
          conversationId,
          intent: "Read the budget.",
        });
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(6);
        expect(lastResult(prompts[5])).toContain('"is_error":true');
        expect(lastResult(prompts[5])).not.toContain(BUDGET);
        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      });

      it("uses no grant for a batch where one timer has none", async () => {
        const { fixture, conversationId } = await budgetThread(engine);
        mockGuardianModel(["allow", "allow", "allow"]);
        fixture.model.reply(
          searchBudget,
          searchBudget,
          callBudget,
          call("watchTimer", {
            after_ms: 1_000,
            intent: "Read the budget again.",
          }),
          DONE,
          callBudget,
          "Could not read it.",
        );
        await fixture.mention({ text: "read the budget", ts: THREAD_TS });
        await fixture.drain();
        await fixture.approve(
          slackApiOutbox.authorizationLinks(TEST_USER_ID)[0]!,
        );
        await fixture.drain();

        await fixture.advanceTime(2);
        await fixture.timerFires({
          conversationId,
          intent: "Check the deploy.",
        });
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(7);
        expect(lastResult(prompts[6])).toContain('"is_error":true');
        expect(lastResult(prompts[6])).not.toContain(BUDGET);
      });
    });

    describe("agent-teams:ancestor-grant-not-inherited", () => {
      it("gives a child's Turn on its own child's result no grant of the timer that started it", async () => {
        const { fixture } = await budgetThread(engine);
        mockGuardianAllows();
        fixture.model.reply(
          searchBudget,
          searchBudget,
          callBudget,
          call("watchTimer", {
            after_ms: 1_000,
            intent: "Have a reader check the budget.",
          }),
          DONE,
          call("startAgent", { task: "TASK-READER.", name: "reader" }),
          "Started the reader.",
          "Noted.",
        );
        fixture.model.replyIn("TASK-HELPER", "HELPER-DONE.");
        fixture.model.replyIn(
          "TASK-READER",
          searchBudget,
          callBudget,
          call("startAgent", { task: "TASK-HELPER.", name: "helper" }),
          "Waiting on the helper.",
          searchBudget,
          callBudget,
          "READER-DONE.",
        );
        await fixture.mention({ text: "read the budget", ts: THREAD_TS });
        await fixture.drain();
        await fixture.approve(
          slackApiOutbox.authorizationLinks(TEST_USER_ID)[0]!,
        );
        await fixture.drain();

        await fireTimers(fixture);
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const reader = fixture.model
          .agentPrompts()
          .filter((prompt) =>
            messageTexts(prompt).some((text) => text.includes("TASK-READER")),
          );
        expect(reader).toHaveLength(7);
        expect(lastResult(reader[2])).toContain(BUDGET);
        expect(lastResult(reader[5])).toContain('"is_error":true');
        expect(lastResult(reader[6])).not.toContain(BUDGET);
        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      });
    });
  },
);
