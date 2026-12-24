import type {
  PluginStartedTaskDefinition,
  PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  pushLiveActivityReasoning,
  type PushApp,
} from "@/chat/notifications/live-activities/push";

const WINDOW_SECONDS = 15;
const CLOCK_SKEW_SECONDS = 1;

const payloadSchema = z
  .object({
    pushedSeq: z.number().int().optional(),
    threadId: z.string().min(1),
  })
  .strict();

export async function startReasoningUpdates(
  tasks: PluginTaskStarter,
  payload: z.output<typeof payloadSchema>,
): Promise<void> {
  const nowSeconds = Date.now() / 1000;
  const nextWindow = Math.floor(nowSeconds / WINDOW_SECONDS) + 1;
  await tasks.start({
    name: "updateReasoning",
    key: `${payload.threadId}:${nextWindow}`,
    delaySeconds:
      Math.ceil(nextWindow * WINDOW_SECONDS - nowSeconds) + CLOCK_SKEW_SECONDS,
    payload,
  });
}

export function updateReasoningTask(
  app: PushApp,
): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run({ payload, tasks }) {
      const { threadId } = payload;
      const next = await pushLiveActivityReasoning(
        app,
        threadId,
        payload.pushedSeq,
      );
      if (next) await startReasoningUpdates(tasks, { ...next, threadId });
    },
  };
}
