import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { hydrateThreadMessages } from "@/threads/messages";
import { logException, logWarn } from "@/chat/logging";
import type { QueueConsumer } from "@/queue/contract";
import {
  resolveThreadTitle,
  scheduleThreadTitle,
} from "@/chat/services/thread-title";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { maybeSyncAssistantTitle } from "@/chat/slack/assistant-thread/title";
import { isDmChannel } from "@/chat/slack/client";
import { coerceThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import type { ClaimedTurn } from "@/core/turn/state";
import { ASSISTANT_THREAD_TITLE_TOPIC } from "./assistant-thread-title-topic";
import { findTurnRequesterSource, readsFirstTurnInputs } from "./requester";

type TitleMessage = { conversationId: string; turnId: string };

const titleTopic = signedTopic<TitleMessage>({
  topic: ASSISTANT_THREAD_TITLE_TOPIC,
  sign: {
    context: "junior.assistant_thread_title.v1",
    schema: z
      .object({
        conversationId: z.string().min(1),
        turnId: z.string().min(1),
        traceContext: z
          .object({ trace: z.string().min(1) })
          .strict()
          .optional(),
      })
      .strict(),
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.turnId,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("slack.assistant_title.queue_message.rejected", attributes),
  attributes: (message) => ({
    "gen_ai.conversation.id": message.conversationId,
  }),
});

export async function queueAssistantThreadTitle(
  ctx: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly unknown[],
): Promise<void> {
  if (!(await readsFirstTurnInputs(ctx, turn, inputs))) return;
  const source = await findTurnRequesterSource(ctx, turn);
  if (source?.kind !== "slack" || !isDmChannel(source.channelId)) return;
  if (!source.threadTs || source.threadTs === source.messageTs) return;
  try {
    await titleTopic.publish(
      ctx,
      { conversationId: turn.conversationId, turnId: turn.turnId },
      { idempotencyKey: `assistant-thread-title:${turn.turnId}` },
    );
  } catch (error) {
    logException(error, "conversation.title.task.failed", {
      "gen_ai.conversation.id": turn.conversationId,
    });
  }
}

export function assistantThreadTitleConsumer(
  app: AppContext,
  engineCtx: Pick<
    EngineContext,
    "executor" | "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
): QueueConsumer {
  return titleTopic.consumer(engineCtx, async (message) => {
    try {
      await syncAssistantThreadTitle(app, engineCtx, message);
    } catch (error) {
      logException(error, "conversation.title.task.failed", {
        "gen_ai.conversation.id": message.conversationId,
      });
    }
  });
}

async function syncAssistantThreadTitle(
  app: AppContext,
  { executor }: Pick<EngineContext, "executor">,
  { conversationId, turnId }: TitleMessage,
): Promise<void> {
  const source = await findTurnRequesterSource({ executor }, { turnId });
  if (source?.kind !== "slack" || !source.threadTs) return;
  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(app, { conversation: thread, conversationId });
  scheduleThreadTitle(app, { conversation: thread, conversationId });
  const title = await resolveThreadTitle(app, { conversationId });
  if (!title) return;
  const { channelId, teamId, threadTs } = source;
  await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId },
    task: () =>
      maybeSyncAssistantTitle({
        channelId,
        getSlackAdapter: () => app.slackAdapter(),
        threadTs,
        title,
      }),
  });
}
