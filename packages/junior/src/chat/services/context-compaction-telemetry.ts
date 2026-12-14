import { AsyncLocalStorage } from "node:async_hooks";
import { runWithLogAttributes } from "@/chat/log-context";
import { withSpan, type SetSpanAttributes } from "@/chat/logging";

export type CompactionMode = "blocking" | "active" | "background" | "idle";

type CompactionWork = "summary" | "swap";

type TurnCompactionWait = Record<CompactionWork, number>;

const turnCompactionWait = new AsyncLocalStorage<TurnCompactionWait>();

export async function withCompactionSpan<T>(
  mode: CompactionMode,
  work: CompactionWork,
  callback: () => Promise<T>,
): Promise<T> {
  const startedAtMs = performance.now();
  try {
    return await runWithLogAttributes({ "app.compaction.mode": mode }, () =>
      withSpan(
        "agent.context_compaction",
        "agent.context_compaction",
        {},
        callback,
      ),
    );
  } finally {
    const wait = turnCompactionWait.getStore();
    if (wait) {
      wait[work] += performance.now() - startedAtMs;
    }
  }
}

export async function measureTurnCompactionWait<T>(
  setTurnAttributes: SetSpanAttributes,
  callback: () => Promise<T>,
): Promise<T> {
  const wait: TurnCompactionWait = { summary: 0, swap: 0 };
  try {
    return await turnCompactionWait.run(wait, callback);
  } finally {
    setTurnAttributes({
      ...(wait.summary > 0
        ? { "app.turn.compaction_wait_ms": Math.round(wait.summary) }
        : undefined),
      ...(wait.swap > 0
        ? { "app.turn.compaction_swap_wait_ms": Math.round(wait.swap) }
        : undefined),
    });
  }
}

type NextInputAttributes = {
  "app.compaction.mode": CompactionMode;
  "app.compaction.next_input.size": number;
  "app.compaction.next_input.over_threshold": boolean;
  "app.compaction.threshold": number;
};

export function createNextInputTracker(): {
  replaced: (mode: CompactionMode, threshold: number) => void;
  attributes: (
    inputSize: number | undefined,
  ) => NextInputAttributes | undefined;
} {
  let pending: { mode: CompactionMode; threshold: number } | undefined;
  return {
    replaced(mode, threshold) {
      pending = { mode, threshold };
    },
    attributes(inputSize) {
      if (!pending || !inputSize) {
        return undefined;
      }
      const { mode, threshold } = pending;
      pending = undefined;
      return {
        "app.compaction.mode": mode,
        "app.compaction.next_input.size": inputSize,
        "app.compaction.next_input.over_threshold": inputSize > threshold,
        "app.compaction.threshold": threshold,
      };
    },
  };
}
