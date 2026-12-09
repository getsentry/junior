// Runs the core Turn engine on this deployment: the queue consumer of wakes,
// with the host's prompt layouts and model settings, and the model client,
// bot settings and tools that the host passes in.
import { stopChildAgentsOf } from "@/chat/child-agents/stop";
import { routeHeldSlackMessages } from "@/chat/ingress/slack-passive-route";
import { findRefusedReplySeqs } from "@/delivery/reply-failed";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { modelStreamFor } from "@/chat/pi/model-streams";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { Delivery } from "@/delivery/deliver";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { completeText } from "@/chat/core-model";
import { createContextImageFitter } from "@/chat/images/model-fit";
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
import {
  advanceConversation,
  type AdvanceTurnOptions,
} from "@/core/turn/advance";
import { createWakeConsumer, type RunWake } from "@/core/turn/wake";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  compat__cacheWarmingWake,
  type ModelClientFactory,
  type WrapModelSend,
} from "./compat__cache-warming";
import { turnCompaction } from "./compaction";
import { compat__touchDetailAfterStep } from "./compat__detail-version";
import { deliverAfterStep } from "./step-delivery";
import {
  compat__writeInputMessages,
  compat__writeTurnStarted,
} from "./compat__inputs-read";
import { refreshEventDestinations } from "./event-location";
import { commitTurnForkHistory } from "./fork-history";
import { createTurnPlacementRules } from "./placement-rules";
import { joinSlackThreads, recordSlackActivity } from "./slack-activity";
import { queueAssistantThreadTitle } from "./assistant-thread-title";
import {
  compat__seedSlackThreadMessages,
  compat__trimSlackThreadMessages,
} from "./compat__slack-thread-backfill";
import { hydrateTurnVisionContext } from "./vision-context";
import { findTurnRequesterSource } from "./requester";
import { inSourceSlackWorkspace } from "./slack-installation";
import { gatewayModelSpans } from "./model-spans";
import {
  inConversationLogContext,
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
import { engineTracer } from "./tracer";

// A step that fails this many times fails its Turn, as main gives a
// Conversation's work five deliveries (chat/task-execution/state.ts
// CONVERSATION_WORK_MAX_DELIVERY_ATTEMPTS). A try that throws can take a
// full lease.
const MAX_ATTEMPTS = 5;
// A failed model request that can work later gets main's three provider
// retries (chat/services/provider-retry.ts PROVIDER_RETRY_DELAYS_MS).
const MAX_MODEL_ATTEMPTS = 4;

/**
 * The model client of core Turns on this deployment: the AI Gateway. Its
 * requests go through `wrapSend`, such as main's cache warming recorder.
 */
export function createGatewayModelClient(
  app: Pick<AppContext, "config" | "state" | "gatewayProviderCopies">,
  wrapSend: WrapModelSend,
): ModelClient {
  const send = wrapSend(modelStreamFor(app));
  // Main fits each image of every request before its cache warming recorder
  // sees it (chat/agent/index.ts:1210-1214), so an image over the provider's
  // limits fails no request, and warmups resend the fitted context.
  const fitImages = createContextImageFitter();
  return modelClient({
    spans: gatewayModelSpans(app.config.bot.name),
    apiKey: () => getGatewayApiKey(app.config.aiGateway.apiKey),
    resolveModel: resolveGatewayModel,
    send: async (model, context, options) =>
      send(
        model,
        { ...context, messages: await fitImages(context.messages) },
        options,
      ),
    tracer: engineTracer,
  });
}

/**
 * The queue consumer of wakes. The host mounts it on `engineCtx.queue`, and
 * gives the app's services, the model client, the bot settings, the tools
 * that its steps use, and the Delivery of the replies that a step commits
 * while its Turn goes on. It builds the prompt layouts once.
 */
export async function turnWakeConsumer(
  engineCtx: HostEngineContext,
  {
    app,
    client,
    bot,
    tools,
    attachmentStorage,
    delivery,
    compat__mainWorkQueue,
  }: {
    app: AppContext;
    client: ModelClientFactory;
    bot: BotConfig;
    tools: TurnToolsBuilder;
    attachmentStorage?: AttachmentStorage | undefined;
    delivery: Delivery;
    compat__mainWorkQueue: ConversationWorkQueue;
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
  const telemetry = stepTelemetry({ executor: engineCtx.executor, app }, bot);
  const defaultClient = client((send) => send);
  const vision = createVisionContextService(app, {
    bot,
    completeText,
    downloadFile: (url) => downloadPrivateSlackFile(app, url),
    listSlackThreadReplies: (input) => listSlackThreadReplies(app, input),
  });
  // Main's kill switch (chat/task-execution/vercel-callback.ts:224-236): with
  // conversation work off, the wake is acknowledged before its signature
  // check, so a missing secret cannot retry it, and no Turn runs.
  const skip = (metadata: QueueMessageMetadata) => {
    if (app.config.conversationWorkEnabled) {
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
    // Each step's Slack status, which its compaction also shows.
    const statuses = new WeakMap<ClaimedTurn, StepStatus>();
    // The wake's last claimed Turn, which its outcome is about. Its
    // `queue.process` names it too.
    let claimedTurnId: string | undefined;
    const cacheWarming = compat__cacheWarmingWake(
      { executor: engineCtx.executor, app },
      client,
    );
    const advance = advanceConversation(
      engineCtx,
      { conversationId: message.conversationId },
      {
        placement: createTurnPlacementRules(app),
        prompt,
        modelSettings,
        // The tools, the prompt layout and the model settings read the Slack
        // facts and Messages that `beforeInputsRead` saves.
        tools: async (turn, inputs, wake) => {
          await joinSlackThreads(app.state, inputs);
          // The thread-context loader reads the image summaries.
          await hydrateTurnVisionContext(
            { executor: engineCtx.executor, app, bot, vision },
            turn,
            inputs,
          );
          // As main, the title goes beside the run, and nothing waits for
          // it.
          await queueAssistantThreadTitle(engineCtx, turn, inputs);
          const warming = await cacheWarming.turn(turn);
          // The status and receipts start after the tools are built, and
          // before any script runs, so they see each script call.
          let status: Awaited<ReturnType<typeof showStepStatus>>;
          let receipts: Awaited<ReturnType<typeof showStepReceipts>>;
          const built = await tools(
            turn,
            inputs,
            wake,
            warming.client,
            async (call, result) => {
              await status?.afterScriptCall(call, result);
              await receipts.afterScriptCall(call, result);
            },
          );
          status = await showStepStatus(app, engineCtx, {
            turnId: turn.turnId,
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
          findRefusedReplySeqs(engineCtx, turn.conversationId),
        maxAttempts: MAX_ATTEMPTS,
        maxModelAttempts: MAX_MODEL_ATTEMPTS,
        // Main's run gives each execution slice this time.
        timeLimitMs: bot.turnTimeoutMs,
        beforeModelCall: turnCompaction({
          app,
          client: defaultClient,
          bot,
          backgroundCompactionQueue: engineCtx.backgroundCompactionQueue,
          onCompactionStart: (turn) =>
            statuses.get(turn)?.show("Compacting context"),
        }),
        // A fork's History base goes first, so its own events never share a
        // seq with the inherited history (`appendHistoryBase`).
        beforeInputsRead: async (turn, inputs) => {
          await recordSlackActivity(
            { executor: engineCtx.executor, app },
            turn,
          );
          await commitTurnForkHistory(app, turn.conversationId, inputs);
          await refreshEventDestinations(app, engineCtx, turn, inputs);
          // Vision and the thread-context loader read the seeded Messages,
          // and `turn_started`'s thread-context cursor goes after them. As
          // main, they save before the inputs, so the Message window, which
          // goes by seq, trims the oldest first.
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
        },
        ...telemetry,
        withStepContext: deliverAfterStep(
          app,
          engineCtx,
          { delivery, botName: bot.name, compat__mainWorkQueue },
          compat__touchDetailAfterStep(engineCtx, (turn, run) => {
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
    } finally {
      // Main stops its recorder when its run ends (chat/agent/index.ts:1774).
      await cacheWarming.stop();
      // As main's run that sees its stop late, also when the run fails
      // (chat/app/conversation-work.ts:122-162), a wake that ran a step
      // stops the child agents that it spawned after the stop. Its tool
      // calls ended before the step gave up its lease.
      if (outcome !== "idle") {
        await stopChildAgentsOf(app, message.conversationId, app.state);
      }
    }
    await recordWakeOutcome(engineCtx, outcome, claimedTurnId);
    // Main's Turn that waits, such as for a sign-in, is not running, so the
    // thread messages that it held get their reply decision now.
    if (outcome === "waiting") {
      await routeHeldSlackMessages(app, engineCtx, message.conversationId);
    }
  };
  return createWakeConsumer(engineCtx, inConversationLogContext(run), {
    skip,
  });
}

/**
 * The step tools of a core Turn, given the model client of its step, which
 * the consumer wraps for cache warming.
 */
export type TurnToolsBuilder = (
  ...args: [
    ...Parameters<AdvanceTurnOptions["tools"]>,
    client: ModelClient,
    afterScriptCall?: ScriptCallObserver,
  ]
) => ReturnType<AdvanceTurnOptions["tools"]>;
