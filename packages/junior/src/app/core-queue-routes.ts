// The routes that the queue pushes core Turn engine messages to: wakes,
// Turn ends, Automation run ends, Slack receipts and reply decisions, the
// work after a Turn, delivery retries, and assistant thread titles.
import type { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { automationTurnEndedConsumer } from "@/chat/automations/turn-ended";
import { slackPassiveRouteConsumer } from "@/chat/ingress/slack-passive-route";
import { slackReceiptTurnEndedConsumer } from "@/chat/providers/slack/turn-receipts";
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
import { assistantThreadTitleConsumer } from "@/turn-steps/assistant-thread-title";
import { createTurnTools } from "@/turn-steps/tools";
import { turnEndTasksConsumer } from "@/turn-steps/turn-end-tasks";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";

/**
 * Mounts the core Turn engine's queue callback routes on `app`. `delivery`
 * sends the replies, and `sendPluginTask` queues the work after a Turn.
 */
export function mountCoreQueueRoutes(
  app: Hono,
  args: {
    context: AppContext;
    engineCtx: HostEngineContext;
    delivery: Delivery;
    attachmentStorage: AttachmentStorage;
    sendPluginTask: SendPluginTask;
    /**
     * Main's queue, which a core Turn's end wakes when main work waited, and
     * which wakes main for the agent inputs that its intake takes.
     */
    conversationWorkQueue: ConversationWorkQueue;
    /** The domains whose sandbox egress carries trace headers. */
    sandboxTracePropagation: SandboxEgressTracePropagationConfig;
  },
): void {
  const { context, engineCtx, delivery, attachmentStorage } = args;
  const chatConfig = context.config;
  const turnEnds = turnEndedConsumer(
    engineCtx,
    delivery,
    context,
    args.conversationWorkQueue,
  );
  const turnEndTasks = turnEndTasksConsumer(
    context,
    engineCtx,
    args.sendPluginTask,
  );
  const automationTurnEnds = automationTurnEndedConsumer(
    context,
    engineCtx,
    delivery,
    args.conversationWorkQueue,
  );
  const slackTurnEnds = slackReceiptTurnEndedConsumer(context, engineCtx);
  const slackPassiveRoutes = slackPassiveRouteConsumer(context, engineCtx);
  const deliveryRetries = deliveryRetryConsumer(
    context,
    engineCtx,
    delivery,
    chatConfig.bot.userName,
    args.conversationWorkQueue,
  );
  const assistantThreadTitles = assistantThreadTitleConsumer(
    context,
    engineCtx,
  );
  let turnWakePOST:
    | ReturnType<typeof engineCtx.queue.createCallback>
    | undefined;
  // Built on the first wake, like the app's other callbacks. It builds the
  // Turn prompt layouts, so building it at startup would slow every cold
  // start, and a failure there would stop every route of the app.
  app.post(JUNIOR_TURN_WAKE_CALLBACK_ROUTE, async (c) => {
    turnWakePOST ??= engineCtx.queue.createCallback(
      await turnWakeConsumer(engineCtx, {
        app: context,
        client: (wrapSend) => createGatewayModelClient(context, wrapSend),
        bot: chatConfig.bot,
        attachmentStorage,
        delivery,
        compat__mainWorkQueue: args.conversationWorkQueue,
        tools: createTurnTools(
          {
            executor: engineCtx.executor,
            app: context,
            attachmentStorage,
            compat__mainWorkQueue: args.conversationWorkQueue,
            sandboxTracePropagation: args.sandboxTracePropagation,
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
