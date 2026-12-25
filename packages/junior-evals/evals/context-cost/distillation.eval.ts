import { afterEach, describe, expect } from "vitest";
import {
  estimateHistoryTokens,
  modelCalls,
  openSandboxProject,
  countSummaryRequests,
  readCompactions,
  readSegments,
  saveResult,
  usageByPrompt,
} from "@junior-evals/fixture/context-cost";
import { webMessage } from "@junior-evals/fixture/inputs";
import { toolCallsOf } from "@junior-evals/fixture/results";
import { test, type Thread } from "@junior-evals/fixture/test";
import { CONTEXT_COST_CASES, WORKSPACE } from "./cases";

const CONTEXT_WINDOW_TOKENS = Number(
  process.env["CONTEXT_COST_WINDOW_TOKENS"] || 100_000,
);
const NOTE = "Thanks. Wait for my next message before you do anything else.";
const ARMS = (["summary", "segments"] as const).filter((arm) =>
  arm.includes(process.env["CONTEXT_COST_ARM"] || ""),
);
const MODEL_ID = process.env["CONTEXT_COST_MODEL"] || "openai/gpt-6-luna";
const CASE_FILTER = process.env["CONTEXT_COST_CASE"] || "";
const FIRST_PAIR = Number(process.env["CONTEXT_COST_FIRST_PAIR"] || 1);
const PAIRS = Number(process.env["CONTEXT_COST_PAIRS"] || 1);
const MAX_USD = Number(process.env["CONTEXT_COST_MAX_USD"] || 5);
let spentUsd = 0;

const runs = CONTEXT_COST_CASES.filter(({ name }) =>
  name.includes(CASE_FILTER),
).flatMap((costCase) =>
  Array.from({ length: PAIRS }, (_, index) => FIRST_PAIR + index).flatMap(
    (pair) =>
      (pair % 2 === 0 ? [...ARMS].reverse() : ARMS).map((arm) => ({
        arm,
        costCase,
        name: costCase.name,
        pair,
      })),
  ),
);

describe("Context cost", () => {
  afterEach(() => {
    spentUsd += modelCalls().all.reduce(
      (total, { costUsd }) => total + costUsd,
      0,
    );
    console.warn(`[evals] $${spentUsd.toFixed(2)} spent`);
  });

  test.for(runs)(
    "$name, pair $pair, $arm",
    async ({ arm, costCase, pair }, { agent, app }) => {
      if (spentUsd >= MAX_USD) throw new Error("The cost limit is reached");
      const { run, optInToContextDistillation } = await agent({
        modelId: MODEL_ID,
        limits: { contextWindowTokens: CONTEXT_WINDOW_TOKENS },
        experimental: { "context-distillation": arm === "segments" },
      });
      if (arm === "segments") await optInToContextDistillation();
      const stages = costCase.stages({
        modelId: MODEL_ID,
        ticket: `OPS-${3100 + pair}`,
      });

      let thread: Thread | undefined;
      const setupPromptTokens: number[] = [];
      for (const history of stages.slice(0, -1)) {
        thread = thread
          ? await thread.continue(webMessage(NOTE), { history })
          : await run(webMessage(NOTE), { history });
        setupPromptTokens.push(modelCalls().agent.at(-1)!.inputTokens);
      }
      const { threadId } = thread!;
      const setup = modelCalls().all;
      const segments = await readSegments(app, threadId);
      const estimatedHistoryTokens = await estimateHistoryTokens(
        app,
        threadId,
        MODEL_ID,
      );

      const sentMs = performance.now();
      const result = await thread!.continue(webMessage(costCase.task), {
        history: stages.at(-1)!,
      });
      const task = modelCalls(setup);
      const compactions = await readCompactions(app, threadId);
      const valid =
        compactions.length === costCase.swaps &&
        result.compactions === 1 &&
        compactions.every(
          ({ reason }) =>
            reason === (arm === "segments" ? "distillation" : "capacity"),
        );
      const checks = await costCase.verify(
        await openSandboxProject(app, threadId, WORKSPACE),
        result,
      );

      saveResult({
        case: costCase.name,
        pair,
        arm,
        model: MODEL_ID,
        contextWindowTokens: CONTEXT_WINDOW_TOKENS,
        valid,
        success: Object.values(checks).every(Boolean),
        checks,
        taskMs: task.agent.at(-1)!.endMs - sentMs,
        historyReads:
          toolCallsOf("searchThreadEvents", result).length +
          toolCallsOf("readThreadEvent", result).length,
        retestedCauses: costCase.retested
          ? result.toolCalls.filter(({ input }) =>
              costCase.retested!.test(JSON.stringify(input)),
            ).length
          : 0,
        contextAfterSwap: task.agent[0]!.inputTokens,
        setupPromptTokens,
        compactions,
        summaryRequests: await countSummaryRequests(app, threadId),
        segments,
        estimatedHistoryTokens,
        setup: usageByPrompt(setup),
        task: usageByPrompt(task.all),
        calls: modelCalls().all.map((call, index) => ({
          ...call,
          endMs: call.endMs - sentMs,
          phase: index < setup.length ? "setup" : "task",
        })),
        tools: result.toolCalls.map(({ input, name }) => ({ name, input })),
        reply: result.replies.at(-1)?.text,
      });

      expect(valid, JSON.stringify({ compactions, segments })).toBe(true);
      expect(checks).toEqual(
        Object.fromEntries(Object.keys(checks).map((key) => [key, true])),
      );
    },
  );
});
