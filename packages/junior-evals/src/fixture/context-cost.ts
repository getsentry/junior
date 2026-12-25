import { appendFileSync } from "node:fs";
import path from "node:path";
import type { AppContext } from "@/app/context";
import { distillationHooks } from "@/chat/compaction/background-compaction";
import { sourceEntries, totalTokens } from "@/chat/distillation/history";
import { loadSegments } from "@/chat/distillation/segments";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
} from "@/chat/runtime/thread-state";
import { compactionDetailsSchema } from "@/threads/compaction-event";
import { projectThreadEvents } from "@/threads/pi-messages";
import { testModelCalls, type ModelCall } from "../model-spans";

const RESULTS_PATH = path.resolve(
  import.meta.dirname,
  "../../context-cost-results.jsonl",
);

export interface SandboxProject {
  read(file: string): Promise<string>;
  node(
    dir: string,
    ...args: string[]
  ): Promise<{ exitCode: number; stdout: string }>;
}

export function modelCalls(after: readonly ModelCall[] = []): {
  agent: ModelCall[];
  all: ModelCall[];
} {
  const all = testModelCalls().slice(after.length);
  return {
    all,
    agent: all.filter(
      ({ op, promptName }) => op === "gen_ai.chat" && !promptName,
    ),
  };
}

export function usageByPrompt(calls: readonly ModelCall[]) {
  const prompts = [
    ...new Set(calls.map(({ op, promptName }) => promptName ?? op)),
  ];
  return Object.fromEntries(
    prompts.map((prompt) => {
      const own = calls.filter(
        ({ op, promptName }) => (promptName ?? op) === prompt,
      );
      const sum = (
        key: "cachedTokens" | "costUsd" | "inputTokens" | "outputTokens",
      ) => own.reduce((total, call) => total + call[key], 0);
      return [
        prompt,
        {
          calls: own.length,
          inputTokens: sum("inputTokens"),
          cachedTokens: sum("cachedTokens"),
          outputTokens: sum("outputTokens"),
          costUsd: sum("costUsd"),
        },
      ];
    }),
  );
}

export async function readCompactions(app: AppContext, threadId: string) {
  const events = await app.stores.events.loadEventsOfType(
    threadId,
    "compaction",
  );
  return events.flatMap(({ data }) =>
    data.type === "compaction"
      ? [compactionDetailsSchema.parse(data.details)]
      : [],
  );
}

export async function readSegments(app: AppContext, threadId: string) {
  return (await loadSegments(app, threadId)).map(
    ({ firstSeq, generation, lastSeq, observations, summarySeq, tokens }) => ({
      firstSeq,
      lastSeq,
      generation,
      tokens,
      observations,
      ofSummary: summarySeq !== undefined,
    }),
  );
}

export async function readSwapFit(
  app: AppContext,
  history: { modelId: string; promptTokens: number; threadId: string },
) {
  const { messages, provenance, replacementSeq, seqs } = projectThreadEvents(
    await app.stores.events.loadCurrentHistory(history.threadId),
  );
  const entries = messages.map((message, index) => ({
    message,
    provenance: provenance[index],
    seq: seqs[index]!,
  }));
  const progress = await distillationHooks(app)?.progress({
    ...history,
    duringTurn: false,
    entries,
    replacementSeq,
  });
  return {
    fits: progress?.covers,
    promptTokens: history.promptTokens,
    estimatedHistoryTokens: totalTokens(sourceEntries({ ...history, entries })),
  };
}

export async function openSandboxProject(
  app: AppContext,
  threadId: string,
  root: string,
): Promise<SandboxProject> {
  const sandbox = getPersistedSandboxState(
    await getPersistedThreadState(app, threadId),
  );
  if (!sandbox) throw new Error("The Thread has no sandbox");
  const session = await app.sandboxProvider.getSession({ name: sandbox.id });
  return {
    async read(file) {
      const content = await session.readFileToBuffer({
        path: `${root}/${file}`,
      });
      if (!content) throw new Error(`The sandbox has no ${root}/${file}`);
      return content.toString("utf8");
    },
    node: async (dir, ...args) =>
      await session.runCommand({ cmd: "node", args, cwd: `${root}/${dir}` }),
  };
}

export function saveResult(result: Record<string, unknown>): void {
  appendFileSync(RESULTS_PATH, `${JSON.stringify(result)}\n`);
}
