// Runs the core Turn engine on this deployment: the queue consumer of wakes,
// with the host's prompt layouts and model settings, and the model client,
// bot settings and tools that the host passes in.
// oxlint-disable-next-line no-restricted-imports -- The core Turn's model stream. Each reply keeps its usage in history; Conversation cost metrics do not count it yet.
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import { completeText } from "@/chat/core-model";
import { listThreadReplies } from "@/chat/slack/channel";
import { downloadPrivateSlackFile } from "@/chat/slack/client";
import { createVisionContextService } from "@/chat/slack/vision-context";
import type { QueueConsumer } from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { modelClient, type ModelClient } from "@/core/model/client";
import {
  advanceConversation,
  type AdvanceTurnOptions,
} from "@/core/turn/advance";
import { createWakeConsumer } from "@/core/turn/wake";
import { compat__touchDetailAfterStep } from "./compat__detail-version";
import { compat__writeInputsRead } from "./compat__inputs-read";
import { turnPlacementRules } from "./placement-rules";
import { recordSlackActivity } from "./slack-activity";
import { hydrateTurnVisionContext } from "./vision-context";
import { gatewayModelSpans } from "./model-spans";
import {
  recordWakeOutcome,
  stepTelemetry,
  withToolPayloadAttributes,
} from "./step-telemetry";
import {
  buildTurnPromptLayouts,
  turnModelSettings,
  turnPromptLayout,
} from "./prompt";

// A step that fails this many times fails its Turn. A try that throws and a
// model request that fails in a way that can work later both count, so a
// step gets main's three provider retries. A try that throws can take a full
// lease.
const MAX_ATTEMPTS = 4;

/** The model client of core Turns on this deployment: the AI Gateway. */
export function createGatewayModelClient(): ModelClient {
  return modelClient({
    spans: gatewayModelSpans,
    apiKey: getGatewayApiKey,
    resolveModel: resolveGatewayModel,
    send: streamSimple,
  });
}

/**
 * The queue consumer of wakes. The host mounts it on `engineCtx.queue`, and
 * gives the app's services, the model client, the bot settings and the tools
 * that its steps use. It builds the prompt layouts once.
 */
export async function turnWakeConsumer(
  engineCtx: EngineContext,
  {
    app,
    client,
    bot,
    tools,
  }: {
    app: AppContext;
    client: ModelClient;
    bot: BotConfig;
    tools: AdvanceTurnOptions["tools"];
  },
): Promise<QueueConsumer> {
  const prompt = turnPromptLayout(
    engineCtx,
    await buildTurnPromptLayouts(
      { executor: engineCtx.executor, app },
      bot.userName,
    ),
  );
  const modelSettings = turnModelSettings({
    executor: engineCtx.executor,
    bot,
  });
  const telemetry = stepTelemetry(engineCtx, bot);
  const vision = createVisionContextService({
    bot,
    completeText,
    downloadFile: downloadPrivateSlackFile,
    listThreadReplies,
  });
  return createWakeConsumer(engineCtx, async (message, metadata) =>
    recordWakeOutcome(
      await advanceConversation(
        engineCtx,
        {
          conversationId: message.conversationId,
          sentAt: metadata.createdAt,
          deliveryCount: metadata.deliveryCount,
        },
        {
          placement: turnPlacementRules,
          client,
          prompt,
          modelSettings,
          // The step's tools come first, and they, the prompt layout and the
          // model settings read the Slack facts that this saves.
          tools: async (turn, inputs) => {
            await recordSlackActivity(
              { executor: engineCtx.executor, app },
              turn,
            );
            // The thread-context loader reads the image summaries.
            await hydrateTurnVisionContext(
              { executor: engineCtx.executor, app, bot, vision },
              turn,
              inputs,
            );
            const built = await tools(turn, inputs);
            return { ...built, hooks: withToolPayloadAttributes(built.hooks) };
          },
          maxAttempts: MAX_ATTEMPTS,
          compat__inputsRead: (turn, inputs) =>
            compat__writeInputsRead(engineCtx, turn, inputs),
          ...telemetry,
          withStepContext: compat__touchDetailAfterStep(
            engineCtx,
            telemetry.withStepContext,
          ),
        },
      ),
    ),
  );
}
