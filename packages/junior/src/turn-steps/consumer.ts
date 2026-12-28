import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { BaseContext } from "@/base-context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import { stopChildAgentsOf } from "@/threads/actions/stop-child-agents";
import { findRefusedReplySeqs } from "@/delivery/reply-failed";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import type { BotConfig } from "@/chat/config";
import type { Delivery } from "@/delivery/deliver";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { createContextImageFitter } from "@/chat/images/model-fit";
import { omitShownHtmlPages } from "@/chat/html-pages/model-context";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import type { ListToolDefinitions } from "@/chat/tool-runtime/types";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import { modelClient, type ModelClient } from "@/core/model/client";
import { advanceThread, type AdvanceTurnOptions } from "@/core/turn/advance";
import { createWakeConsumer, type RunWake } from "@/core/turn/wake";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  cacheWarmingWake,
  type ModelClientFactory,
  type WrapModelSend,
} from "./cache-warming";
import { turnCompaction } from "./compaction";
import { deliverAfterStep } from "./step-delivery";
import { turnStartFacts } from "./turn-started";
import { refreshEventDestinations } from "./event-location";
import { createTurnPlacementRules } from "./placement-rules";
import {
  runTurnHooks,
  startTurnProgress,
  withTurnSource,
  type TurnProgress,
} from "@/chat/core-hooks/turn-hooks";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { runTurnStartedTasks } from "./turn-started-tasks";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { gatewayModelTelemetry } from "./model-telemetry";
import {
  recordWakeOutcome,
  stepTelemetry,
  withToolPayloadAttributes,
} from "./step-telemetry";
import { inThreadLogContext } from "@/turn-records/turn-log-context";
import {
  buildTurnPromptLayouts,
  turnModelSettings,
  turnPromptLayout,
} from "./prompt";
import type { TurnEngineContext } from "./engine-context";
import type { ScriptCallObserver } from "./script-pipeline";
import { createWakeSandboxes, type WakeSandboxes } from "./wake-sandboxes";

const MAX_ATTEMPTS = 5;
const MAX_MODEL_ATTEMPTS = 4;

export function createGatewayModelClient(
  app: Pick<BaseContext, "config" | "state"> & GatewayProvidersContext,
  wrapSend: WrapModelSend,
): ModelClient {
  const send = wrapSend(tracedModelStreamFor(app));
  const fitImages = createContextImageFitter();
  return modelClient({
    telemetry: gatewayModelTelemetry(app.config.bot.name),
    apiKey: () => getGatewayApiKey(app.config.aiGateway.apiKey),
    resolveModel: resolveGatewayModel,
    send: async (model, context, options) =>
      send(
        model,
        {
          ...context,
          messages: await fitImages(omitShownHtmlPages(context.messages)),
        },
        options,
      ),
  });
}

export async function turnWakeConsumer(
  engineCtx: TurnEngineContext,
  {
    app,
    client,
    bot,
    tools,
    listToolDefinitions,
    attachmentStorage,
    delivery,
    sendPluginTask,
  }: {
    app: EngineAppContext;
    client: ModelClientFactory;
    bot: BotConfig;
    tools: TurnToolsBuilder;
    listToolDefinitions: ListToolDefinitions;
    attachmentStorage?: AttachmentStorage | undefined;
    delivery: Delivery;
    sendPluginTask?: SendPluginTask | undefined;
  },
): Promise<QueueConsumer> {
  const prompt = turnPromptLayout(
    engineCtx,
    await buildTurnPromptLayouts(
      { executor: engineCtx.executor, app, attachmentStorage },
      bot,
    ),
  );
  const modelSettings = turnModelSettings({
    executor: engineCtx.executor,
    bot,
  });
  const defaultClient = client((send) => send);
  const skip = (metadata: QueueMessageMetadata) => {
    if (app.config.threadWorkEnabled) {
      return false;
    }
    logWarn("conversation.work.processing.disabled", {
      "app.queue.consumer_group": metadata.consumerGroup,
      "app.queue.delivery_count": metadata.deliveryCount,
      "app.queue.message_id": metadata.messageId,
      "app.queue.topic_name": metadata.topicName,
    });
    return true;
  };
  const run: RunWake = async (message) => {
    const { endAgentRun, ...telemetry } = stepTelemetry(
      { executor: engineCtx.executor, app },
      bot,
    );
    const shown = new WeakMap<ClaimedTurn, TurnProgress>();
    let claimedTurnId: string | undefined;
    const cacheWarming = cacheWarmingWake(
      { executor: engineCtx.executor, app },
      client,
      listToolDefinitions,
    );
    const sandboxes = createWakeSandboxes();
    const advance = advanceThread(
      engineCtx,
      { threadId: message.threadId },
      {
        placement: createTurnPlacementRules(app),
        prompt,
        modelSettings,
        tools: async (turn, inputs, wake) => {
          const step = { engineCtx, inputs, turn };
          await runTurnHooks(app, (hooks) => hooks.stepStarted?.(step));
          const warming = await cacheWarming.turn(turn);
          let progress: TurnProgress | undefined;
          const built = await tools(
            turn,
            inputs,
            wake,
            warming.client,
            sandboxes,
            async (call, result) => {
              await progress?.afterScriptCall(call, result);
            },
          );
          const started = await startTurnProgress(app, step);
          progress = started;
          shown.set(turn, started);
          const { onTextStop } = built;
          return {
            ...built,
            hooks: withToolPayloadAttributes({
              ...built.hooks,
              afterCall: async (input) => {
                const ended = built.hooks?.afterCall
                  ? await built.hooks.afterCall(input)
                  : { result: input.result };
                const end = {
                  ...ended,
                  result: await started.afterCall(input.call, ended.result),
                };
                warming.afterCall(input, end);
                return end;
              },
            }),
            afterReply: async (messages, signal) => {
              warming.afterReply(messages);
              return await built.afterReply(messages, signal);
            },
            ...(onTextStop
              ? {
                  onTextStop: async (reply, signal) => {
                    const next = await onTextStop(reply, signal);
                    warming.afterTextStop(next);
                    return next;
                  },
                }
              : undefined),
            close: async () => {
              await started.release();
              await warming.close();
              await built.close();
            },
          };
        },
        historyOmissions: (turn) =>
          findRefusedReplySeqs(engineCtx, turn.threadId),
        maxAttempts: MAX_ATTEMPTS,
        maxModelAttempts: MAX_MODEL_ATTEMPTS,
        timeLimitMs: bot.turnTimeoutMs,
        beforeModelCall: turnCompaction({
          app,
          client: defaultClient,
          bot,
          backgroundCompactionQueue: engineCtx.backgroundCompactionQueue,
          onCompactionStart: (turn) => shown.get(turn)?.compacting(),
        }),
        beforeInputsTaken: async (turn, inputs) => {
          await runTurnHooks(app, (hooks) =>
            hooks.beforeInputsTaken?.({ engineCtx, inputs, turn }),
          );
          await refreshEventDestinations(app, engineCtx, turn, inputs);
          return await turnStartFacts(engineCtx, turn, inputs);
        },
        afterInputsTaken: async (turn, inputs) => {
          await runTurnHooks(app, (hooks) =>
            hooks.afterInputsTaken?.({ engineCtx, inputs, turn }),
          );
          await runTurnStartedTasks(
            app,
            engineCtx,
            turn,
            inputs,
            sendPluginTask,
          );
        },
        ...telemetry,
        withStepContext: deliverAfterStep(
          app,
          engineCtx,
          { delivery, botName: bot.name },
          (turn, run) => {
            claimedTurnId = turn.turnId;
            setSpanAttributes({ "app.turn.id": turn.turnId });
            return telemetry.withStepContext(turn, async () =>
              withTurnSource(
                app,
                await findTurnRequesterSource(engineCtx, turn),
                run,
              ),
            );
          },
        ),
      },
    );
    let outcome: Awaited<typeof advance> | undefined;
    try {
      outcome = await advance;
      const workerOutcome = await recordWakeOutcome(
        engineCtx,
        outcome,
        claimedTurnId,
      );
      endAgentRun(workerOutcome === "stopped" ? "cancelled" : undefined);
    } catch (error) {
      endAgentRun("internal_error");
      throw error;
    } finally {
      await cacheWarming.stop();
      try {
        await sandboxes.recordWorkState();
      } finally {
        sandboxes.close();
      }
      if (outcome !== "idle") {
        await stopChildAgentsOf(app, message.threadId, app.state);
      }
    }
    if (outcome === "waiting") {
      await runTurnHooks(app, (hooks) =>
        hooks.waiting?.({ engineCtx, threadId: message.threadId }),
      );
    }
  };
  return createWakeConsumer(engineCtx, inThreadLogContext(run), {
    skip,
  });
}

export type TurnToolsBuilder = (
  ...args: [
    ...Parameters<AdvanceTurnOptions["tools"]>,
    client: ModelClient,
    sandboxes: WakeSandboxes,
    afterScriptCall?: ScriptCallObserver,
  ]
) => ReturnType<AdvanceTurnOptions["tools"]>;
