// Compaction at the ends of a Turn on each engine: a reply or a `noReply`
// call that ends the Turn above the compaction limit does not compact, and a
// request whose kept context alone is at the input limit still goes out.
import { describe, expect, it, vi } from "vitest";
import { calculateContextCompactionTriggerTokens } from "@/chat/services/context-budget";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  type Engine,
  ENGINES,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";

const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const CONTEXT_WINDOW = 40_000;
const TRIGGER = calculateContextCompactionTriggerTokens({
  contextWindow: CONTEXT_WINDOW,
});
const SUMMARY_ASK = "Write a summary of the conversation so far.";
const SUMMARY = "<summary>The person asked for the deploy checksum.</summary>";
// No line breaks: the repeated filler stays one Markdown paragraph, which
// replies parse fast.
const LOG_LINE = "deploy-log-line|";
// About 950 tokens: enough to take a request just below the limit above it.
const LONG_TEXT = "Build 7421 has the same checksum. ".repeat(110).trim();

// The emulator reports one token per four characters of the request and of
// the reply.
function requestTokens(prompt: AgentPrompt): number {
  const chars =
    prompt.system.length +
    JSON.stringify({ messages: prompt.messages, tools: prompt.tools }).length;
  return Math.ceil(chars / 4);
}

/** A reply that brings its model call's reported usage to `tokens`. */
const historyAt = (tokens: number) => (prompt: AgentPrompt) =>
  LOG_LINE.repeat(
    Math.ceil(((tokens - requestTokens(prompt)) * 4) / LOG_LINE.length),
  );

const isSummaryRequest = (prompt: AgentPrompt) =>
  messageTexts(prompt).at(-1)?.includes(SUMMARY_ASK) ?? false;

/**
 * Two Turns: the first leaves the history just below the compaction limit,
 * and the second ends with `last`, which takes it above.
 */
async function lastStepCrossesLimit(engine: Engine, last: AgentStep) {
  vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(CONTEXT_WINDOW));
  const fixture = await createEngineFixture({ engine });
  // A background summary follows the second Turn's last reply.
  fixture.model.reply({ text: historyAt(TRIGGER - 500) }, last, SUMMARY);
  await fixture.mention({ text: "find the deploy checksum", ts: THREAD_TS });
  await fixture.drain();
  const requestsBefore = fixture.model.agentRequests();
  const postsBefore = fixture.slackPosts(THREAD_TS).length;

  await fixture.mention({
    text: "compare it with build 7421",
    ts: NEXT_TS,
    threadTs: THREAD_TS,
  });
  await fixture.drain();

  const events = await fixture.events(fixture.conversationId(THREAD_TS));
  return {
    turnRequests: fixture.model
      .agentPrompts()
      .slice(requestsBefore)
      .filter((prompt) => !isSummaryRequest(prompt)),
    posts: fixture.slackPosts(THREAD_TS).slice(postsBefore),
    compactions: events.filter(({ type }) => type === "compaction"),
    outcome: events.filter(({ type }) => type === "turn_completed").at(-1)
      ?.payload["outcome"],
  };
}

/** Each loading message that a status of the test showed. */
const statusTexts = () =>
  slackApiOutbox
    .calls("assistant.threads.setStatus")
    .flatMap(({ params }) => [
      String(params["status"]),
      ...(Array.isArray(params["loading_messages"])
        ? params["loading_messages"].map(String)
        : []),
    ]);

describe.each(ENGINES)(
  "Compaction at a Turn's end on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:no-compaction-after-run-end", () => {
      it("replies once and ends without compacting when the final reply crosses the limit", async () => {
        const result = await lastStepCrossesLimit(engine, { text: LONG_TEXT });

        expect(result.turnRequests).toHaveLength(1);
        expect(result.posts).toEqual([LONG_TEXT]);
        expect(result.compactions).toEqual([]);
        expect(result.outcome).toBe("success");
        expect(statusTexts().join("\n")).not.toMatch(/compact/i);
      });

      it("ends with no reply and without compacting when a noReply call crosses the limit", async () => {
        const result = await lastStepCrossesLimit(engine, {
          text: "",
          toolCalls: [{ name: "noReply", arguments: { note: LONG_TEXT } }],
        });

        expect(result.turnRequests).toHaveLength(1);
        expect(result.posts).toEqual([]);
        expect(result.compactions).toEqual([]);
        expect(result.outcome).toBe("no_reply");
        expect(statusTexts().join("\n")).not.toMatch(/compact/i);
      });
    });

    describe("model-prompt:over-input-limit-request-still-sent", () => {
      it("sends the request without a summary, and fails the Turn with main's reply when it is too long", async () => {
        // The system prompt and tools alone are over this window's input
        // limit, so no summary can get the context under it.
        vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", "8000");
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          error: {
            status: 400,
            message: "prompt is too long: 213462 tokens > 200000 maximum",
          },
        });

        await fixture.mention({
          text: "what is the capital of France?",
          ts: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        expect(isSummaryRequest(prompts[0]!)).toBe(false);
        expect(
          fixture
            .slackPosts(THREAD_TS)
            .map((post) =>
              post.replace(/event_id=[0-9a-f]{32}/, "event_id=<id>"),
            ),
        ).toEqual([
          "Anthropic (claude-opus-5.5) rejected this request as invalid. Please revise the request or ask an administrator to check the model configuration. Reference: `event_id=<id>`.",
        ]);
        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(events.filter(({ type }) => type === "compaction")).toEqual([]);
        expect(
          events.find(({ type }) => type === "turn_failed")?.payload,
        ).toMatchObject({ failureCode: "model_execution_failed" });
        expect(statusTexts().join("\n")).not.toMatch(/compact/i);
      });
    });
  },
);
