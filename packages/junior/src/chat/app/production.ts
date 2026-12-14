import type { AppContext } from "@/app/context-types";
import { createSlackRuntime } from "@/chat/app/factory";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import type { SlackWebhookServices } from "@/chat/ingress/slack-webhook";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  createThreadWork,
  type ThreadWorkCallbackOptions,
} from "@/chat/app/thread-work";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { createPausedTurns } from "@/chat/task-execution/turn-wake";

/** Create production-backed services for Slack webhook ingress. */
export function createProductionSlackWebhookServices(options: {
  app: AppContext;
  queue: ThreadWorkQueue;
  services?: JuniorRuntimeServiceOverrides;
}): SlackWebhookServices {
  const threadStore = options.app.stores.conversations;
  const runtime = createSlackRuntime({
    app: options.app,
    getSlackAdapter: () => options.app.slackAdapter(),
    pausedTurns: createPausedTurns(options.app),
    // Webhook ingress only starts and refreshes assistant threads. Turns run
    // in conversation work, so this runtime never sends a plugin task.
    sendPluginTask: createVercelPluginTaskSender(options.app),
    services: options.services,
  });
  return {
    app: options.app,
    getSlackAdapter: () => options.app.slackAdapter(),
    getUserTokenStore: () => createUserTokenStore(options.app),
    conversationStore: threadStore,
    queue: options.queue,
    runtime,
  };
}

/** Return the production queue callback options for conversation work. */
export function createProductionThreadWorkOptions(options: {
  agentRunner: AgentRunner;
  app: AppContext;
  queue: ThreadWorkQueue;
  sendPluginTask: SendPluginTask;
  services?: JuniorRuntimeServiceOverrides;
  waitUntil: (task: Promise<unknown>) => void;
}): ThreadWorkCallbackOptions {
  const threadStore = options.app.stores.conversations;
  return createThreadWork({
    agentRunner: options.agentRunner,
    app: options.app,
    conversationStore: threadStore,
    getSlackAdapter: () => options.app.slackAdapter(),
    queue: options.queue,
    sendPluginTask: options.sendPluginTask,
    services: options.services,
    waitUntil: options.waitUntil,
  });
}
