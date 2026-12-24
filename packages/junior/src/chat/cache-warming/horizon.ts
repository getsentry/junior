import type { BaseContext } from "@/base-context";
import { IDLE_HORIZON_MS } from "./model";
import { sendCacheWarmup } from "./queue";

export async function sendCacheWarmingHorizon(
  app: Pick<BaseContext, "config" | "queue">,
  input: {
    threadId: string;
    generation: string;
    sinceMs: number;
    horizonMs: number;
    step: number;
  },
): Promise<void> {
  const dueIdleMs = Math.min(input.step * IDLE_HORIZON_MS, input.horizonMs);
  await sendCacheWarmup(
    app,
    {
      kind: "horizon",
      threadId: input.threadId,
      generation: input.generation,
      ...(input.step > 1 ? { step: input.step } : undefined),
    },
    input.sinceMs + dueIdleMs - Date.now(),
  );
}
