import { stopChildAgentsOf } from "@/chat/child-agents/stop";
import { routeHeldSlackMessages } from "@/chat/ingress/slack-passive-route";
import { findRefusedReplySeqs } from "@/delivery/reply-failed";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { Delivery } from "@/delivery/deliver";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { completeText } from "@/chat/core-model";
import { createContextImageFitter } from "@/chat/images/model-fit";
import { omitShownHtmlPages } from "@/chat/html-pages/model-context";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import { showStepReceipts } from "@/chat/providers/slack/turn-receipts";
import {
  showStepStatus,
  type StepStatus,
} from "@/chat/providers/slack/turn-status";
import { listSlackThreadReplies } from "@/chat/slack/channel";
import { downloadPrivateSlackFile } from "@/chat/slack/client";
import { createVisionContextService } from "@/chat/slack/vision-context";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import { modelClient, type ModelClient } from "@/core/model/client";
import { advanceThread, type AdvanceTurnOptions } from "@/core/turn/advance";
import { createWakeConsumer, type RunWake } from "@/core/turn/wake";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  compat__cacheWarmingWake,
  type ModelClientFactory,
  type WrapModelSend,
} from "./compat__cache-warming";
import { turnCompaction } from "./compaction";
import { touchDetailAfterStep } from "./detail-touch";
import { deliverAfterStep } from "./step-delivery";
import {
  compat__writeInputMessages,
  compat__writeTurnStarted,
} from "./compat__inputs-read";
import { refreshEventDestinations } from "./event-location";
import { createTurnPlacementRules } from "./placement-rules";
import { joinSlackThreads, recordSlackActivity } from "./slack-activity";
import { queueAssistantThreadTitle } from "./assistant-thread-title";
import {
  compat__seedSlackThreadMessages,
  compat__trimSlackThreadMessages,
} from "./compat__slack-thread-backfill";
import { hydrateTurnVisionContext } from "./vision-context";
import { findTurnRequesterSource } from "./requester";
import { runTurnStartedTasks } from "./turn-started-tasks";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { inSourceSlackWorkspace } from "./slack-installation";
import { gatewayModelTelemetry } from "./model-telemetry";
import {
  inThreadLogContext,
  recordWakeOutcome,
  stepTelemetry,
  withToolPayloadAttributes,
} from "./step-telemetry";
import {
  buildTurnPromptLayouts,
  turnModelSettings,
  turnPromptLayout,
} from "./prompt";
import type { HostEngineContext } from "./engine-context";
import type { ScriptCallObserver } from "./script-pipeline";
import { createWakeSandboxes, type WakeSandboxes } from "./wake-sandboxes";

const MAX_ATTEMPTS = 5;
const MAX_MODEL_ATTEMPTS = 4;

export function createGatewayModelClient(
  app: Pick<AppContext, "config" | "state" | "gatewayProviderCopies">,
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
  engineCtx: HostEngineContext,
  {
    app,
    client,
    bot,
    tools,
    attachmentStorage,
    delivery,
    sendPluginTask,
  }: {
    app: AppContext;
    client: ModelClientFactory;
    bot: BotConfig;
    tools: TurnToolsBuilder;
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
  const vision = createVisionContextService(app, {
    bot,
    completeText,
    downloadFile: (url) => downloadPrivateSlackFile(app, url),
    listSlackThreadReplies: (input) => listSlackThreadReplies(app, input),
  });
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
    const statuses = new WeakMap<ClaimedTurn, StepStatus>();
    let claimedTurnId: string | undefined;
    const cacheWarming = compat__cacheWarmingWake(
      { executor: engineCtx.executor, app },
      client,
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
          await joinSlackThreads(app.state, inputs);
          await hydrateTurnVisionContext(
            { executor: engineCtx.executor, app, bot, vision },
            turn,
            inputs,
          );
          await queueAssistantThreadTitle(engineCtx, turn, inputs);
          const warming = await cacheWarming.turn(turn);
          let status: Awaited<ReturnType<typeof showStepStatus>>;
          let receipts: Awaited<ReturnType<typeof showStepReceipts>>;
          const built = await tools(
            turn,
            inputs,
            wake,
            warming.client,
            sandboxes,
            async (call, result) => {
              await status?.afterScriptCall(call, result);
              await receipts.afterScriptCall(call, result);
            },
          );
          status = await showStepStatus(app, engineCtx, {
            turnId: turn.turnId,
            threadId: turn.threadId,
            inputs,
            loadingMessages: bot.loadingMessages,
          });
          if (status) statuses.set(turn, status);
          receipts = await showStepReceipts(app, engineCtx, turn, inputs);
          const { onTextStop } = built;
          return receipts.watch({
            ...built,
            hooks: withToolPayloadAttributes({
              ...built.hooks,
              afterCall: async (input) => {
                const ended = built.hooks?.afterCall
                  ? await built.hooks.afterCall(input)
                  : { result: input.result };
                const end = status
                  ? {
                      ...ended,
                      result: await status.afterCall(input.call, ended.result),
                    }
                  : ended;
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
              await status?.release();
              await receipts.release();
              await warming.close();
              await built.close();
            },
          });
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
          onCompactionStart: (turn) =>
            statuses.get(turn)?.show("Compacting context"),
        }),
        beforeInputsRead: async (turn, inputs) => {
          await recordSlackActivity(
            { executor: engineCtx.executor, app },
            turn,
          );
          await refreshEventDestinations(app, engineCtx, turn, inputs);
          await compat__seedSlackThreadMessages(
            { executor: engineCtx.executor, app },
            turn,
            inputs,
          );
          await compat__writeInputMessages(engineCtx, turn, inputs);
          await compat__trimSlackThreadMessages(
            { executor: engineCtx.executor, app },
            bot,
            turn,
            inputs,
          );
          await compat__writeTurnStarted(engineCtx, turn, inputs);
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
          touchDetailAfterStep(engineCtx, (turn, run) => {
            claimedTurnId = turn.turnId;
            setSpanAttributes({ "app.turn.id": turn.turnId });
            return telemetry.withStepContext(turn, async () =>
              inSourceSlackWorkspace(
                app,
                await findTurnRequesterSource(engineCtx, turn),
                run,
              ),
            );
          }),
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
      sandboxes.close();
      if (outcome !== "idle") {
        await stopChildAgentsOf(app, message.threadId, app.state);
      }
    }
    if (outcome === "waiting") {
      await routeHeldSlackMessages(app, engineCtx, message.threadId);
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
