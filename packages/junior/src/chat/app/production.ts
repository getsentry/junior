import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { createSlackRuntime } from "@/chat/app/factory";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import {
  getSlackBotToken,
  getSlackClientId,
  getSlackClientSecret,
  getSlackSigningSecret,
} from "@/chat/config";
import { createChatSdkLogger } from "@/chat/logging";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import type { SlackWebhookServices } from "@/chat/ingress/slack-webhook";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import { getConversationStore } from "@/chat/db";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  createConversationWork,
  type ConversationWorkCallbackOptions,
} from "@/chat/app/conversation-work";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { createPausedTurns } from "@/chat/task-execution/turn-wake";

let productionSlackAdapter: SlackAdapter | undefined;

function createProductionSlackAdapter(): SlackAdapter {
  const signingSecret = getSlackSigningSecret();
  const botToken = getSlackBotToken();
  const clientId = getSlackClientId();
  const clientSecret = getSlackClientSecret();

  if (!signingSecret) {
    throw new Error("SLACK_SIGNING_SECRET is required");
  }

  return createJuniorSlackAdapter({
    logger: createChatSdkLogger().child("slack"),
    signingSecret,
    ...(botToken ? { botToken } : undefined),
    ...(clientId ? { clientId } : undefined),
    ...(clientSecret ? { clientSecret } : undefined),
  });
}

/** Return the lazily initialized production Slack adapter. */
export function getProductionSlackAdapter(): SlackAdapter {
  productionSlackAdapter ??= createProductionSlackAdapter();
  return productionSlackAdapter;
}

/** Create production-backed services for Slack webhook ingress. */
export function createProductionSlackWebhookServices(options: {
  app: AppContext;
  queue: ConversationWorkQueue;
  services?: JuniorRuntimeServiceOverrides;
}): SlackWebhookServices {
  const conversationStore = getConversationStore();
  const runtime = createSlackRuntime({
    app: options.app,
    getSlackAdapter: getProductionSlackAdapter,
    pausedTurns: createPausedTurns(options.app),
    // Webhook ingress only starts and refreshes assistant threads. Turns run
    // in conversation work, so this runtime never sends a plugin task.
    sendPluginTask: createVercelPluginTaskSender(options.app),
    services: options.services,
  });
  return {
    app: options.app,
    getSlackAdapter: getProductionSlackAdapter,
    getUserTokenStore: () => createUserTokenStore(options.app),
    conversationStore,
    queue: options.queue,
    runtime,
  };
}

/** Return the production queue callback options for conversation work. */
export function createProductionConversationWorkOptions(options: {
  agentRunner: AgentRunner;
  app: AppContext;
  queue: ConversationWorkQueue;
  sendPluginTask: SendPluginTask;
  services?: JuniorRuntimeServiceOverrides;
  waitUntil: (task: Promise<unknown>) => void;
}): ConversationWorkCallbackOptions {
  const conversationStore = getConversationStore();
  return createConversationWork({
    agentRunner: options.agentRunner,
    app: options.app,
    conversationStore,
    getSlackAdapter: getProductionSlackAdapter,
    queue: options.queue,
    sendPluginTask: options.sendPluginTask,
    services: options.services,
    waitUntil: options.waitUntil,
  });
}
