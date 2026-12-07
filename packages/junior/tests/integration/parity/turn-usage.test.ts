// The model usage that a Turn stores with its metrics on each engine: the
// sum of its model calls, with the calls that a retry dropped.
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { juniorConversationMetrics } from "@/db/schema";
import {
  REFUSAL_FALLBACK_MODEL,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000100";
// Longer than the steps of a Turn with instant model replies take.
const SIGN_IN_WAIT_MS = 1_500;

const testApp = useAppContext();

// The emulator reports one token per four characters of the request, about
// as this counts them, and of the reply.
function requestTokens(prompt: AgentPrompt): number {
  const chars =
    prompt.system.length +
    JSON.stringify({ messages: prompt.messages, tools: prompt.tools }).length;
  return Math.ceil(chars / 4);
}

/** The metrics of the Conversation's only Run, by metric. */
async function runMetrics(conversationId: string) {
  const rows = await testApp()
    .sql.db()
    .select({
      runId: juniorConversationMetrics.runId,
      metric: juniorConversationMetrics.metric,
      value: juniorConversationMetrics.value,
    })
    .from(juniorConversationMetrics)
    .where(eq(juniorConversationMetrics.conversationId, conversationId));
  expect(new Set(rows.map(({ runId }) => runId)).size).toBe(1);
  return Object.fromEntries(rows.map(({ metric, value }) => [metric, value]));
}

/** Whether `tokens` is the emulator's count of the requests' input. */
function expectInputOf(tokens: number | undefined, prompts: AgentPrompt[]) {
  const sum = prompts.reduce(
    (total, prompt) => total + requestTokens(prompt),
    0,
  );
  // JSON escapes count a little more here than in the emulator.
  expect(tokens).toBeGreaterThan(sum * 0.97);
  expect(tokens).toBeLessThanOrEqual(sum);
}

describe.each(ENGINES)("Turn usage on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:turn-usage-accumulates", () => {
    it("stores the sum of the Turn's model calls with the ended Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "systemTime", arguments: {} }] },
        "Done.",
      );

      await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
      await fixture.drain();

      const prompts = [...fixture.model.agentPrompts()];
      expect(prompts).toHaveLength(2);
      const metrics = await runMetrics(fixture.conversationId(THREAD_TS));
      expectInputOf(metrics["input_tokens"], prompts);
      // "Done." is two tokens, and the tool call is more.
      expect(metrics["output_tokens"]).toBeGreaterThan(2);
      expect(metrics["total_tokens"]).toBe(
        metrics["input_tokens"]! + metrics["output_tokens"]!,
      );
      expect(metrics["cost_micro_usd"]).toBeGreaterThan(0);
    });
  });

  describe("model-prompt:failed-turn-zero-usage", () => {
    it("stores zero usage for a Turn whose model request failed", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({
        text: "",
        error: { status: 400, message: "MODEL-REFUSED" },
      });

      await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
      await fixture.drain();

      const { duration_ms: durationMs, ...usage } = await runMetrics(
        fixture.conversationId(THREAD_TS),
      );
      expect(durationMs).toBeGreaterThan(0);
      expect(usage).toEqual({
        total_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_tokens: 0,
        cost_micro_usd: 0,
      });
    });
  });

  describe("model-prompt:turn-duration-active-time", () => {
    it("leaves a sign-in wait out of the Turn's duration", async () => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      const fixture = await createEngineFixture({
        engine,
        plugins: [evalOAuthPlugin],
      });
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "evalOauth_issues", arguments: {} }] },
        "Done.",
      );

      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();
      const [link] = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      // The Turn waits for the sign-in while this time passes.
      await new Promise((resolve) => setTimeout(resolve, SIGN_IN_WAIT_MS));
      await fixture.approve(link!);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Done.");
      const metrics = await runMetrics(fixture.conversationId(THREAD_TS));
      expect(metrics["duration_ms"]).toBeGreaterThan(0);
      expect(metrics["duration_ms"]).toBeLessThan(SIGN_IN_WAIT_MS);
    });
  });

  describe("model-prompt:discarded-retry-usage-counted", () => {
    it("counts the refused reply that the fallback model's retry dropped", async () => {
      vi.stubEnv("AI_REFUSAL_FALLBACK_MODEL", REFUSAL_FALLBACK_MODEL);
      const fixture = await createEngineFixture({ engine });
      // Six tokens, and two.
      fixture.model.reply(
        { text: "I can't help with that.", refusal: true },
        "Answer.",
      );

      await fixture.mention({ text: "Plan the launch.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Answer."]);
      const prompts = [...fixture.model.agentPrompts()];
      expect(prompts).toHaveLength(2);
      const metrics = await runMetrics(fixture.conversationId(THREAD_TS));
      expectInputOf(metrics["input_tokens"], prompts);
      expect(metrics["output_tokens"]).toBe(8);
    });
  });
});
