import type { AppContext } from "@/app/context-types";
import { IDLE_HORIZON_MS } from "./model";
import { sendCacheWarmup } from "./queue";

export async function sendCacheWarmingHorizon(
  app: Pick<AppContext, "config" | "queue">,
  input: {
    conversationId: string;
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
      conversationId: input.conversationId,
      generation: input.generation,
      ...(input.step > 1 ? { step: input.step } : undefined),
    },
    input.sinceMs + dueIdleMs - Date.now(),
  );
}
