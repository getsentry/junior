import type { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import { createToolsFor } from "@/app/tool-support/create-tools";
import { staticToolDefinitions } from "@/app/tool-support/registry";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { automationTurnEndedConsumer } from "@/automations/turn-ended";
import { slackPassiveRouteConsumer } from "@/chat/ingress/slack-passive-route";
import { slackReceiptTurnEndedConsumer } from "@/chat/providers/slack/turn-receipts";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import { deliveryRetryConsumer, type Delivery } from "@/delivery/deliver";
import {
  JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE,
  JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE,
  JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
  JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE,
  JUNIOR_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
} from "@/deployment";
import {
  createGatewayModelClient,
  turnWakeConsumer,
} from "@/turn-steps/consumer";
import { assistantThreadTitleConsumer } from "@/chat/slack/assistant-thread/title-work";
import { createTurnTools } from "@/turn-steps/tools";
import { saveSlackUserNames } from "@/chat/slack/user";
import { turnEndTasksConsumer } from "@/turn-steps/turn-end-tasks";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import type { SandboxEgressTracePropagationConfig } from "@/chat/egress/tracing";

export function mountCoreQueueRoutes(
  app: Hono,
  args: {
    context: AppContext;
    engineCtx: HostEngineContext;
    delivery: Delivery;
    attachmentStorage: AttachmentStorage;
    sendPluginTask: SendPluginTask;
    sandboxTracePropagation: SandboxEgressTracePropagationConfig;
  },
): void {
  const { context, engineCtx, delivery, attachmentStorage } = args;
  const chatConfig = context.config;
  const turnEnds = turnEndedConsumer(engineCtx, delivery, context);
  const turnEndTasks = turnEndTasksConsumer(context, engineCtx, {
    saveSlackUserNames: (teamId, userIds) =>
      saveSlackUserNames(context, teamId, userIds),
    sendPluginTask: args.sendPluginTask,
  });
  const automationTurnEnds = automationTurnEndedConsumer(context, engineCtx);
  const slackTurnEnds = slackReceiptTurnEndedConsumer(context, engineCtx);
  const slackPassiveRoutes = slackPassiveRouteConsumer(context, engineCtx);
  const deliveryRetries = deliveryRetryConsumer(
    context,
    engineCtx,
    delivery,
    chatConfig.bot.name,
  );
  const assistantThreadTitles = assistantThreadTitleConsumer(
    context,
    engineCtx,
  );
  let turnWakePOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_TURN_WAKE_CALLBACK_ROUTE, async (c) => {
    turnWakePOST ??= engineCtx.queue.createCallback(
      await turnWakeConsumer(engineCtx, {
        app: context,
        client: (wrapSend) => createGatewayModelClient(context, wrapSend),
        bot: chatConfig.bot,
        attachmentStorage,
        delivery,
        sendPluginTask: args.sendPluginTask,
        listToolDefinitions: staticToolDefinitions,
        tools: createTurnTools(
          {
            executor: engineCtx.executor,
            app: context,
            createTools: createToolsFor(context),
            attachmentStorage,
            sandboxTracePropagation: args.sandboxTracePropagation,
            deliverSlackSignIn,
          },
          chatConfig.bot,
        ),
      }),
    );
    return turnWakePOST(c.req.raw);
  });
  let turnEndedPOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_TURN_ENDED_CALLBACK_ROUTE, (c) => {
    turnEndedPOST ??= engineCtx.queue.createCallback(turnEnds);
    return turnEndedPOST(c.req.raw);
  });
  let automationTurnEndedPOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE, (c) => {
    automationTurnEndedPOST ??=
      engineCtx.queue.createCallback(automationTurnEnds);
    return automationTurnEndedPOST(c.req.raw);
  });
  let slackTurnEndedPOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE, (c) => {
    slackTurnEndedPOST ??= engineCtx.queue.createCallback(slackTurnEnds);
    return slackTurnEndedPOST(c.req.raw);
  });
  let slackPassiveRoutePOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE, (c) => {
    slackPassiveRoutePOST ??=
      engineCtx.queue.createCallback(slackPassiveRoutes);
    return slackPassiveRoutePOST(c.req.raw);
  });
  let turnEndTasksPOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE, (c) => {
    turnEndTasksPOST ??= engineCtx.queue.createCallback(turnEndTasks);
    return turnEndTasksPOST(c.req.raw);
  });
  let deliveryRetryPOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_DELIVERY_RETRY_CALLBACK_ROUTE, (c) => {
    deliveryRetryPOST ??= engineCtx.queue.createCallback(deliveryRetries);
    return deliveryRetryPOST(c.req.raw);
  });
  let assistantThreadTitlePOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  app.post(JUNIOR_ASSISTANT_THREAD_TITLE_CALLBACK_ROUTE, (c) => {
    assistantThreadTitlePOST ??= engineCtx.queue.createCallback(
      assistantThreadTitles,
    );
    return assistantThreadTitlePOST(c.req.raw);
  });
}
