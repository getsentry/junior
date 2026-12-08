import type { AppContext } from "@/app/context-types";
import { completeDecision, completeText } from "@/chat/core-model";
import { executeAgentRun as executeAgentRunImpl } from "@/chat/agent";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import { downloadPrivateSlackFile } from "@/chat/slack/client";
import { listSlackThreadReplies } from "@/chat/slack/channel";
import {
  createSubscribedReplyPolicy,
  type SubscribedReplyPolicy,
  type SubscribedReplyPolicyDeps,
} from "@/chat/services/subscribed-reply-policy";
import {
  createVisionContextService,
  type VisionContextDeps,
  type VisionContextService,
} from "@/chat/slack/vision-context";
import {
  createAgentRunner,
  type AgentRunner,
} from "@/chat/runtime/agent-runner";
import { createTurnLifecycle } from "@/conversations/turn-lifecycle";
import { executeTurn, type ExecuteTurn } from "@/chat/runtime/turn-execution";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";

export interface JuniorRuntimeServices {
  executeTurn: ExecuteTurn;
  subscribedReplyPolicy: SubscribedReplyPolicy;
  visionContext: VisionContextService;
}

export interface JuniorRuntimeServiceOverrides {
  agentRunner?: AgentRunner;
  subscribedReplyPolicy?: Partial<Omit<SubscribedReplyPolicyDeps, "bot">>;
  sandbox?: {
    tracePropagation?: SandboxEgressTracePropagationConfig;
  };
  visionContext?: Partial<Omit<VisionContextDeps, "bot">>;
}

/** Build the Turn services of one Slack runtime from the app's config. */
export function createJuniorRuntimeServices(
  app: AppContext,
  overrides: JuniorRuntimeServiceOverrides = {},
): JuniorRuntimeServices {
  const { bot } = app.config;
  const visionContext = createVisionContextService(app, {
    attachmentStorage: overrides.visionContext?.attachmentStorage,
    bot,
    completeText: overrides.visionContext?.completeText ?? completeText,
    listSlackThreadReplies:
      overrides.visionContext?.listSlackThreadReplies ??
      ((input) => listSlackThreadReplies(app, input)),
    downloadFile:
      overrides.visionContext?.downloadFile ??
      ((url) => downloadPrivateSlackFile(app, url)),
  });
  const agentRunner =
    overrides.agentRunner ??
    createAgentRunner(executeAgentRunImpl, {
      app,
      bindMessageAgent: (request) =>
        bindMessageAgent(app, request, {
          queue: () => createVercelConversationWorkQueue(app),
        }),
      bindSpawnAgent: (request) =>
        bindSpawnAgent(app, request, {
          maxAgentDepth: bot.maxAgentDepth,
          queue: () => createVercelConversationWorkQueue(app),
        }),
      tracePropagation: overrides.sandbox?.tracePropagation,
    });

  return {
    executeTurn: async (run, saveResult) =>
      await executeTurn(
        app,
        agentRunner,
        run,
        saveResult,
        createTurnLifecycle(app),
      ),
    subscribedReplyPolicy: createSubscribedReplyPolicy(app, {
      bot,
      completeDecision:
        overrides.subscribedReplyPolicy?.completeDecision ??
        ((params) => completeDecision(app, params)),
    }),
    visionContext,
  };
}
