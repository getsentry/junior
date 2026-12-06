// Rules of a child agent's own Turn, on each engine: a child past its
// tool-call limit reports its progress, and a child never waits for a
// person's sign-in.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { conversationPendingMessagesReportSchema } from "@/api/schema/conversation-pending-messages";
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/services/turn-limit";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  SPARE_STEPS,
  THREAD_TS,
  calls,
  delegate,
  promptWith,
  requestsWith,
  resultsIn,
  rootResults,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { ENGINES, type createEngineFixture } from "../../fixtures/engine";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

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

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// The sign-in that a Conversation waits for, if any.
async function pendingAuthorization(fixture: Fixture, conversationId: string) {
  const response = await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}/pending-messages`,
    {},
  );
  return conversationPendingMessagesReportSchema.parse(await response.json())
    .authorization;
}

const TIME = calls({ name: "systemTime", arguments: {} });

describe.each(ENGINES)(
  "child agent Turn rules on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:child-budget-progress", () => {
      it("gives the parent a child's progress as its done result when the child uses its tool-call budget", async () => {
        const { fixture, run } = await delegate(
          { engine, limits: { maxToolCallsPerTurn: 1 } },
          calls(startAgent({ task: "TASK-BUDGET.", name: "checker" })),
        );
        // The second call is past the limit and gets the wrap-up result.
        fixture.model.replyIn(
          "TASK-BUDGET",
          TIME,
          TIME,
          "PROGRESS: one of three checks done.",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(
          prompts
            .filter((prompt) => promptWith([prompt], "TASK-BUDGET"))
            .map((prompt) => toolResults(prompt).length),
        ).toEqual([0, 1, 1]);
        expect(
          toolResults(
            prompts.filter((prompt) => promptWith([prompt], "TASK-BUDGET"))[2],
          ),
        ).toEqual([TURN_LIMIT_WRAP_UP_MESSAGE]);
        const result = promptWith(
          prompts,
          "PROGRESS: one of three checks done.\n</agent-result>",
        );
        expect(messageTexts(result!).at(-1)).toMatch(
          /^<agent-result conversation_id="agent:[^"]+" name="checker" source="child_agent" status="done"/,
        );
        // The parent's result Turn ends with its reply.
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Started.", "Noted."]);
      });
    });

    describe("agent-teams:child-no-sign-in-wait", () => {
      it("fails a child's call that needs a person's sign-in at once, with no wait and no link", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const { fixture, run } = await delegate(
          { engine, plugins: [budgetPlugin] },
          calls(startAgent({ task: "TASK-SIGN-IN.", name: "budgets" })),
        );
        fixture.model.replyIn(
          "TASK-SIGN-IN",
          calls({
            name: "searchMcpTools",
            arguments: {
              provider: EVAL_MCP_AUTH_PROVIDER,
              intent: "look up the budget",
            },
          }),
          "CHILD-AFTER-SEARCH",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const childId = JSON.parse(rootResults(prompts, 1)[0]!)
          .conversation_id as string;
        // The call fails at once, and the child goes on in the same Turn.
        expect(resultsIn(prompts, "TASK-SIGN-IN")).toEqual([
          "Authorization is required for eval-auth, but this turn cannot start an authorization flow.",
        ]);
        expect(requestsWith(prompts, "TASK-SIGN-IN")).toBe(2);
        expect(await pendingAuthorization(fixture, childId)).toBeFalsy();
        expect(
          promptWith(prompts, "CHILD-AFTER-SEARCH\n</agent-result>"),
        ).toBeDefined();
        // No sign-in link goes to anyone.
        expect(fixture.slackMessages()).toEqual([
          { channel: TEST_CHANNEL_ID, text: "Started." },
          { channel: TEST_CHANNEL_ID, text: "Noted." },
        ]);
      });
    });
  },
);
