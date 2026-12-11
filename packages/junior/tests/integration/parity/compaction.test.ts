import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it, vi } from "vitest";
import { agentHistoryItemSchema } from "@/core/history/items";
import {
  decodeAgentHistoryPayload,
  isAgentHistoryType,
  type AgentHistoryType,
} from "@/core/history/rows";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  calculateContextCompactionTargetTokens,
  calculateContextCompactionTriggerTokens,
  calculateContextInputLimitTokens,
  getAgentBackgroundCompactionMarkTokens,
} from "@/chat/services/context-budget";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";
import {
  AGENT_MODEL,
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  type Engine,
  ENGINES,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";

const THREAD_TS = "1712345.000100";
const FIRST_ASK = "find the deploy checksum";
const NEXT_ASK = "compare it with build 7421";
const LAST_ASK = "and with build 7422";
const SUMMARY = "The person asked for the deploy checksum of build 7420.";
const SUMMARY_ASK = "Write a summary of the conversation so far.";
const ANSWER = "Build 7421 has the same checksum.";
// No line breaks: the repeated filler stays one Markdown paragraph, which
// replies parse fast.
const LOG_LINE = "deploy-log-line|";
const TODO_TITLE = "Rotate the deploy key";

/** The compaction limits of a context window, as main derives them. */
function limits(contextWindow: number) {
  const trigger = calculateContextCompactionTriggerTokens({ contextWindow });
  return {
    contextWindow,
    trigger,
    inputLimit: calculateContextInputLimitTokens({ contextWindow }),
    target: calculateContextCompactionTargetTokens(trigger),
    backgroundMark: getAgentBackgroundCompactionMarkTokens(
      AGENT_MODEL,
      contextWindow,
    ),
  };
}

const LIMITS = limits(40_000);
const between = (low: number, high: number) => Math.floor((low + high) / 2);

// The emulator reports one token per four characters of the request and of
// the reply.
const EMULATOR_CHARS_PER_TOKEN = 4;

function inputTokens(prompt: AgentPrompt): number {
  const chars =
    prompt.system.length +
    JSON.stringify({ messages: prompt.messages, tools: prompt.tools }).length;
  return Math.ceil(chars / EMULATOR_CHARS_PER_TOKEN);
}

/**
 * A reply that brings its model call's reported usage to `tokens`. Main's
 * estimate of the next history starts from that usage, so the next Turn
 * starts at about `tokens` on both engines, whatever each one's system
 * prompt and tools cost.
 */
function historyAt(tokens: number) {
  return (prompt: AgentPrompt) => {
    const replyTokens = tokens - inputTokens(prompt);
    if (replyTokens <= 0) {
      throw new Error(`The request alone is above ${tokens} tokens`);
    }
    const chars = replyTokens * EMULATOR_CHARS_PER_TOKEN;
    return LOG_LINE.repeat(Math.ceil(chars / LOG_LINE.length));
  };
}

/** A message that main's estimator counts at `tokens` or more. */
function messageOf(tokens: number): string {
  const estimate = (text: string) =>
    estimateMessagesTokens(
      [{ role: "user", content: text, timestamp: 0 } as PiMessage],
      AGENT_MODEL,
    );
  const perLine = estimate(LOG_LINE.repeat(1_000)) / 1_000;
  let text = LOG_LINE.repeat(Math.floor(tokens / perLine));
  while (estimate(text) < tokens) text += LOG_LINE;
  return text;
}

const isSummaryRequest = (prompt: AgentPrompt) =>
  messageTexts(prompt).at(-1)?.includes(SUMMARY_ASK) ?? false;
const textsOf = (prompt: AgentPrompt) => messageTexts(prompt).join("\n");
/** The Turn context parts of each user message that has any. */
const turnContextParts = (prompt: AgentPrompt) =>
  prompt.messages.flatMap((message) => {
    const parts = messageTexts({ ...prompt, messages: [message] }).filter(
      (text) => text.startsWith("<runtime-turn-context>"),
    );
    return parts.length > 0 ? [parts] : [];
  });
/** Answers the agent request or the background summary request, by kind. */
const summaryOrAnswer = (prompt: AgentPrompt) =>
  isSummaryRequest(prompt) ? `<summary>${SUMMARY}</summary>` : ANSWER;

async function startConversation(engine: Engine, contextWindow: number) {
  vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(contextWindow));
  const fixture = await createEngineFixture({ engine });
  const mention = async (text: string, ts: string) => {
    if (ts === THREAD_TS) await fixture.mention({ text, ts });
    else await fixture.mention({ text, ts, threadTs: THREAD_TS });
  };
  const compactions = async () =>
    (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
      (event) => event.type === "compaction",
    );
  return { fixture, mention, compactions };
}

/** Two Turns, where the second starts with history at `tokens`. */
async function secondTurnAt(
  engine: Engine,
  tokens: number,
  ...secondTurn: Parameters<
    Awaited<ReturnType<typeof createEngineFixture>>["model"]["reply"]
  >
) {
  const conversation = await startConversation(engine, LIMITS.contextWindow);
  const { fixture, mention } = conversation;
  fixture.model.reply({ text: historyAt(tokens) }, ...secondTurn);
  await mention(FIRST_ASK, THREAD_TS);
  await fixture.drain();
  await mention(NEXT_ASK, "1712345.000200");
  await fixture.drain();
  return { ...conversation, prompts: fixture.model.agentPrompts() };
}

describe.each(ENGINES)("Compaction on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:blocking-compaction-at-turn-start", () => {
    it("summarizes a Turn's oversized history before its first request, and keeps the earlier ask and the current ask once", async () => {
      const { fixture, prompts, compactions } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      expect(prompts).toHaveLength(3);
      expect(isSummaryRequest(prompts[1]!)).toBe(true);
      const texts = messageTexts(prompts[2]!);
      const at = (text: string) =>
        texts.findIndex((message) => message.includes(text));
      expect(at(FIRST_ASK)).toBeGreaterThanOrEqual(0);
      expect(at(FIRST_ASK)).toBeLessThan(at(SUMMARY));
      expect(at(SUMMARY)).toBeLessThan(at(NEXT_ASK));
      // The current ask stays whole, once.
      expect(textsOf(prompts[2]!).split(NEXT_ASK)).toHaveLength(2);
      expect(at(LOG_LINE)).toBe(-1);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(1);
    });

    it("summarizes with the new Turn's context, and keeps it with the earlier context in one message", async () => {
      const { prompts } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      const [first, summary, answer] = prompts.map(turnContextParts);
      // The summary request's history ends with the new Turn's context.
      expect(summary).toEqual([first![0], [expect.any(String)]]);
      expect(messageTexts(prompts[1]!).at(-2)).toBe(summary![1]![0]);
      // After the summary, one message holds the kept and the new context.
      expect(answer).toEqual([[expect.any(String), summary![1]![0]]]);
    });

    it("shows that it compacts the context", async () => {
      // The status shows a new text only after 1.2 s, so the summary waits.
      const summary = heldReply(`<summary>${SUMMARY}</summary>`);
      void summary.requested.then(() => setTimeout(summary.release, 1_500));
      const { fixture } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        summary.step,
        ANSWER,
      );

      const statuses = slackApiOutbox
        .calls("assistant.threads.setStatus")
        .filter(
          ({ params }) => params["thread_ts"] === fixture.slackTs(THREAD_TS),
        )
        .map(({ params }) => String(params["loading_messages"]));
      expect(statuses).toContain("Compacting context");
    });
  });

  describe("model-prompt:compaction-cost-recorded", () => {
    it("stores the summary's cost on the compaction event", async () => {
      const { compactions } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      const [compaction] = await compactions();
      expect(compaction?.payload["costUsd"]).toBeGreaterThan(0);
    });
  });

  describe("model-prompt:compaction-keeps-only-durable-context", () => {
    it("keeps one copy of the session context after a summary", async () => {
      const { prompts } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      const before = textsOf(prompts[0]!);
      const after = textsOf(prompts[2]!);
      expect(before.split("<actor>")).toHaveLength(2);
      expect(after.split("<actor>")).toHaveLength(2);
    });
  });

  describe("model-prompt:agents-md-context", () => {
    it("keeps one copy of AGENTS.md after a summary", async () => {
      const { fixture, mention, compactions } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      const repo = "/vercel/sandbox/repos/demo";
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            {
              name: "bash",
              arguments: {
                command: `mkdir -p ${repo} && cd ${repo} && git init -q && printf 'Use pnpm.' > AGENTS.md`,
              },
            },
          ],
        },
        { text: historyAt(between(LIMITS.trigger, LIMITS.inputLimit)) },
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      await mention(NEXT_ASK, "1712345.000200");
      await fixture.drain();

      expect(await compactions()).toHaveLength(1);
      const answer = fixture.model.agentPrompts().at(-1)!;
      expect(
        messageTexts(answer).filter((text) =>
          text.startsWith(`# AGENTS.md instructions for ${repo}`),
        ),
      ).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
    });
  });

  describe("model-prompt:context-budget-thresholds", () => {
    it("keeps the history just below 0.9 of the context window", async () => {
      const { fixture, prompts, compactions } = await secondTurnAt(
        engine,
        LIMITS.trigger - 1_000,
        ANSWER,
        // The answer's request is above the background mark, so a background
        // summary follows it.
        `<summary>${SUMMARY}</summary>`,
      );

      expect(prompts.filter(isSummaryRequest).length).toBeLessThanOrEqual(1);
      expect(textsOf(prompts[1]!)).toContain(LOG_LINE);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(0);
    });

    it("compacts the history just above 0.9 of the context window", async () => {
      const { prompts, compactions } = await secondTurnAt(
        engine,
        LIMITS.trigger + 1_000,
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      expect(isSummaryRequest(prompts[1]!)).toBe(true);
      expect(await compactions()).toHaveLength(1);
    });
  });

  describe("model-prompt:summary-failure", () => {
    it("keeps the history and answers when the summary fails below the input limit", async () => {
      const { fixture, prompts, compactions } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        { text: "", error: { status: 400, message: "summary failed" } },
        ANSWER,
        // A background summary also follows the answer.
        `<summary>${SUMMARY}</summary>`,
      );

      expect(isSummaryRequest(prompts[1]!)).toBe(true);
      expect(textsOf(prompts[2]!)).toContain(LOG_LINE);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(0);
    });

    it("fails the Turn when the summary fails at the input limit", async () => {
      const { prompts, compactions } = await secondTurnAt(
        engine,
        LIMITS.inputLimit + 1_000,
        { text: "", error: { status: 400, message: "summary failed" } },
      );

      expect(prompts).toHaveLength(2);
      expect(isSummaryRequest(prompts[1]!)).toBe(true);
      expect(await compactions()).toHaveLength(0);
    });
  });

  describe("model-prompt:empty-output-continuation", () => {
    // The emulator sends no reply without an event, so a space stands for
    // an empty reply.
    it("tries once more after an empty reply in a compacted history", async () => {
      const { fixture, prompts } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        " ",
        ANSWER,
      );

      expect(prompts).toHaveLength(4);
      expect(textsOf(prompts[3]!)).toContain(SUMMARY);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(ANSWER);
    });

    it("tries only once", async () => {
      const { prompts } = await secondTurnAt(
        engine,
        between(LIMITS.trigger, LIMITS.inputLimit),
        `<summary>${SUMMARY}</summary>`,
        " ",
        " ",
      );

      expect(prompts).toHaveLength(4);
    });
  });

  describe("model-prompt:active-compaction-between-model-calls", () => {
    it("summarizes between model calls and keeps the instruction once", async () => {
      const { fixture, mention, compactions } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      fixture.model.reply(
        {
          text: historyAt(between(LIMITS.trigger, LIMITS.inputLimit)),
          toolCalls: [{ name: "systemTime", arguments: {} }],
        },
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );

      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(3);
      expect(isSummaryRequest(prompts[1]!)).toBe(true);
      const after = textsOf(prompts[2]!);
      // The instruction stays whole, once, after the summary.
      expect(after.split(FIRST_ASK)).toHaveLength(2);
      expect(after).toContain(SUMMARY);
      expect(after).not.toContain(LOG_LINE);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(1);
    });

    // JSON escapes each backslash as two characters, so the provider counts
    // more of the request than the size estimate does. Only the measured
    // usage of the reply that the steering came during shows that the step
    // is over the threshold. A 100k window keeps the slow-to-parse blob short.
    it("summarizes after a reply that steering came during, from that request's measured size", async () => {
      const { contextWindow, trigger, inputLimit } = limits(100_000);
      const { fixture, mention, compactions } = await startConversation(
        engine,
        contextWindow,
      );
      const noted = heldReply("Noted.");
      fixture.model.reply("ok", noted, `<summary>${SUMMARY}</summary>`, ANSWER);
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      const base = inputTokens(fixture.model.agentPrompts()[0]!);
      // About 0.5 measured tokens per backslash.
      const blob = "\\".repeat(2 * (between(trigger, inputLimit) - base));

      await mention(`export:\n${blob}`, "1712345.000200");
      await noted.requested;
      await mention(NEXT_ASK, "1712345.000300");
      noted.release();
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(inputTokens(prompts[1]!)).toBeGreaterThan(trigger);
      expect(isSummaryRequest(prompts[2]!)).toBe(true);
      const after = textsOf(prompts[3]!);
      expect(after.split(NEXT_ASK)).toHaveLength(2);
      expect(after).not.toContain(blob);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(ANSWER);
      expect(await compactions()).toHaveLength(1);
    });
  });

  describe("model-prompt:background-job-stale-history", () => {
    it("writes no summary when a Turn replaces the History during the summary call", async () => {
      const { fixture, mention, compactions } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      const late = heldReply(`<summary>Late summary.</summary>`);
      const answer = heldReply(ANSWER);
      fixture.model.reply(
        { text: historyAt(between(LIMITS.backgroundMark, LIMITS.trigger)) },
        // The second Turn's request is above the background mark, so a
        // background summary follows it. Its reply puts the History above
        // the input limit, where the next Turn cannot wait for that summary.
        { text: historyAt(LIMITS.inputLimit + 1_000) },
        late,
        `<summary>${SUMMARY}</summary>`,
        answer,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      await mention(NEXT_ASK, "1712345.000200");
      await late.requested;
      // The summary runs longer than a Turn waits for a running summary
      // (RUNNING_SUMMARY_WAIT_MS in chat/services/context-compaction-swap.ts).
      installTestClock().set(Date.now() + 46_000);

      // So the third Turn replaces the History before its first request.
      await mention(LAST_ASK, "1712345.000300");
      await answer.requested;
      expect(await compactions()).toHaveLength(1);
      late.release();
      answer.release();
      await fixture.drain();

      expect(
        fixture.model.agentPrompts().filter(isSummaryRequest),
      ).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(ANSWER);
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(events.map((event) => event.type)).toContain(
        "compaction_requested",
      );
      expect(
        events.filter((event) => event.type === "compaction_prepared"),
      ).toEqual([]);
    });
  });

  describe("model-prompt:compaction-skip-rules", () => {
    const wide = limits(100_000);
    it("skips the summary when the kept instruction alone is above the target", async () => {
      const instructionTokens = Math.ceil(wide.target * 1.03);
      const { fixture, mention, compactions } = await startConversation(
        engine,
        wide.contextWindow,
      );
      fixture.model.reply(
        {
          text: historyAt(
            between(wide.trigger, wide.inputLimit) - instructionTokens,
          ),
        },
        ANSWER,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      const instruction = messageOf(instructionTokens);
      await mention(instruction, "1712345.000200");
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts.filter(isSummaryRequest)).toHaveLength(0);
      expect(prompts).toHaveLength(2);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(0);
    });
  });

  describe("product-features:todos-compaction-snapshot", () => {
    it("lists the open To-dos in the summary request", async () => {
      const { fixture, mention, compactions } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            {
              name: "todos_updateTodos",
              arguments: { add: [{ title: TODO_TITLE }] },
            },
          ],
        },
        { text: historyAt(between(LIMITS.trigger, LIMITS.inputLimit)) },
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      await mention(NEXT_ASK, "1712345.000200");
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(4);
      expect(isSummaryRequest(prompts[2]!)).toBe(true);
      const summary = messageTexts(prompts[3]!).find((text) =>
        text.includes(SUMMARY),
      );
      expect(summary).toContain(TODO_TITLE);
      expect(await compactions()).toHaveLength(1);
    });
  });

  describe("model-prompt:background-summary-request", () => {
    /** The background compaction events of the Conversation, in order. */
    const backgroundFacts = async (
      fixture: Awaited<ReturnType<typeof startConversation>>["fixture"],
    ) =>
      (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
        (event) =>
          event.type === "compaction_requested" ||
          event.type === "compaction_prepared",
      );

    it("prepares a summary after a Turn's last reply at the background mark, with that request's prefix", async () => {
      const { fixture } = await secondTurnAt(
        engine,
        between(LIMITS.backgroundMark, LIMITS.trigger),
        ANSWER,
        `<summary>${SUMMARY}</summary>`,
      );

      const [, turn, summary] = fixture.model.agentPrompts();
      expect(isSummaryRequest(summary!)).toBe(true);
      // The provider can read the Turn's cached prefix.
      expect(summary!.system).toBe(turn!.system);
      expect(summary!.tools).toEqual(turn!.tools);
      expect(textsOf(summary!)).toContain(ANSWER);
      expect((await backgroundFacts(fixture)).map((e) => e.type)).toEqual([
        "compaction_requested",
        "compaction_prepared",
      ]);
      expect((await backgroundFacts(fixture))[1]?.payload).toMatchObject({
        outcome: "ready",
        costUsd: expect.any(Number),
      });
    });

    it("prepares a summary with the request's prefix after a Turn that starts on a History replacement with nothing after it", async () => {
      const { fixture, mention } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      fixture.model.reply(
        { text: historyAt(between(LIMITS.backgroundMark, LIMITS.trigger)) },
        ANSWER,
        `<summary>${SUMMARY}</summary>`,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      // Between the Turns, a History replacement keeps the agent history as
      // it is, and nothing comes after it.
      const conversationId = fixture.conversationId(THREAD_TS);
      const replacementHistory = (await fixture.events(conversationId))
        .filter((event) => isAgentHistoryType(event.type))
        .map((event) => ({
          item: agentHistoryItemSchema.parse({
            ...decodeAgentHistoryPayload(
              event.type as AgentHistoryType,
              event.payload,
            ),
            type: event.type,
          }),
        }));
      await fixture.replaceHistory(conversationId, {
        createdAtMs: Date.now(),
        data: { type: "compaction", modelId: AGENT_MODEL, replacementHistory },
      });
      await mention(NEXT_ASK, "1712345.000200");
      await fixture.drain();

      expect((await backgroundFacts(fixture)).map((e) => e.type)).toEqual([
        "compaction_requested",
        "compaction_prepared",
      ]);
      expect((await backgroundFacts(fixture))[1]?.payload).toMatchObject({
        outcome: "ready",
      });
      const [, turn, summary] = fixture.model.agentPrompts();
      expect(isSummaryRequest(summary!)).toBe(true);
      expect(summary!.system).toBe(turn!.system);
      expect(summary!.tools).toEqual(turn!.tools);
    });

    it("requests nothing after a last reply below the background mark", async () => {
      const { fixture } = await secondTurnAt(
        engine,
        LIMITS.backgroundMark / 2,
        ANSWER,
      );

      expect(fixture.model.agentPrompts()).toHaveLength(2);
      expect(await backgroundFacts(fixture)).toEqual([]);
    });

    it("requests between model calls, after the tool results, once", async () => {
      const { fixture, mention } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      const addTodo = (title: string) => ({
        name: "todos_updateTodos",
        arguments: { add: [{ title }] },
      });
      fixture.model.reply(
        {
          text: historyAt(between(LIMITS.backgroundMark, LIMITS.trigger)),
          toolCalls: [addTodo("Find the checksum")],
        },
        // This model call's request is above the mark.
        { text: "", toolCalls: [addTodo(TODO_TITLE)] },
        // The next model call and the job's summary request can come in
        // either order.
        { text: summaryOrAnswer },
        { text: summaryOrAnswer },
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();

      const summary = fixture.model.agentPrompts().find(isSummaryRequest);
      // The mark comes after the second tool result and before the answer.
      expect(JSON.stringify(summary?.messages)).toContain(TODO_TITLE);
      expect(JSON.stringify(summary?.messages)).not.toContain(ANSWER);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(
        (await backgroundFacts(fixture)).filter(
          (event) => event.type === "compaction_requested",
        ),
      ).toHaveLength(1);
    });
  });

  describe("model-prompt:prepared-summary-swap", () => {
    it("swaps in a prepared summary at Turn start with no summary request", async () => {
      const { fixture, mention, compactions } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      fixture.model.reply(
        // The next request is above the background mark, below the trigger.
        { text: historyAt(between(LIMITS.backgroundMark, LIMITS.trigger)) },
        { text: historyAt(between(LIMITS.trigger, LIMITS.inputLimit)) },
        `<summary>${SUMMARY}</summary>`,
        ANSWER,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      await mention(NEXT_ASK, "1712345.000200");
      await fixture.drain();
      const before = fixture.model.agentRequests();
      await mention(LAST_ASK, "1712345.000300");
      await fixture.drain();

      const prompts = fixture.model.agentPrompts().slice(before);
      expect(prompts).toHaveLength(1);
      expect(textsOf(prompts[0]!)).toContain(SUMMARY);
      expect(textsOf(prompts[0]!)).not.toContain(LOG_LINE);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(await compactions()).toHaveLength(1);
    });
  });

  describe("model-prompt:running-summary-defer-or-wait", () => {
    it("waits at the input limit for a running summary and swaps it in", async () => {
      const { fixture, mention } = await startConversation(
        engine,
        LIMITS.contextWindow,
      );
      const summary = heldReply(`<summary>${SUMMARY}</summary>`);
      fixture.model.reply(
        { text: historyAt(between(LIMITS.backgroundMark, LIMITS.trigger)) },
        { text: historyAt(LIMITS.inputLimit + 1_000) },
        summary,
        ANSWER,
      );
      await mention(FIRST_ASK, THREAD_TS);
      await fixture.drain();
      await mention(NEXT_ASK, "1712345.000200");
      await Promise.race([summary.requested, fixture.drain()]);
      const before = fixture.model.agentRequests();
      await mention(LAST_ASK, "1712345.000300");
      // Main waits for the running summary only once the Turn has started.
      await vi.waitFor(async () =>
        expect(
          (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
            (event) => event.type === "turn_started",
          ),
        ).toHaveLength(3),
      );
      summary.release();
      await fixture.drain();

      const prompts = fixture.model.agentPrompts().slice(before);
      expect(prompts).toHaveLength(1);
      expect(textsOf(prompts[0]!)).toContain(SUMMARY);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
    });
  });
});
