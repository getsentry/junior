import { AsyncLocalStorage } from "node:async_hooks";
import { runWithLogAttributes } from "@/chat/log-context";
import { withSpan } from "@/chat/logging";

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
