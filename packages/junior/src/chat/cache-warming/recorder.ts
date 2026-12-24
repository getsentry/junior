import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { TurnStepsContext } from "@/chat/core-hooks/engine-app-context";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { logWarn } from "@/chat/logging";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import type { ToolDefinitionsSource } from "./definitions";
import { CACHE_RETENTION, type ModelRequest } from "./request";
import { createToolWaitWarmer } from "./tool-wait";
import {
  ANSWER_TOOL_ENDINGS,
  recordModelCall,
  stopIdleWarmups,
  type CacheWarmingTurn,
  type TurnEnding,
} from "./warmup";

export interface CacheWarmingRecorder {
  wrap(base: AgentRequestStreamFn): AgentRequestStreamFn;
  record(message: AssistantMessage): Promise<void>;
  toolsReturned(): void;
  answerToolEnded(toolName: string): void;
  stop(): Promise<void>;
}

export function createCacheWarmingRecorder(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue" | "paths"> &
    Pick<ThreadsContext, "stores"> &
    PluginsContext &
    GatewayProvidersContext &
    Pick<TurnStepsContext, "builtSystemPrompts">,
  threadId: string,
  turn: CacheWarmingTurn,
  definitionsSource: ToolDefinitionsSource,
): CacheWarmingRecorder {
  let lastRequest: ModelRequest | undefined;
  let lastCall:
    | { request: ModelRequest; message: AssistantMessage }
    | undefined;
  let answerToolEnding: TurnEnding | undefined;
  let idleEnded = false;
  let warmupsStopped: Promise<void> | undefined;
  const toolWait = createToolWaitWarmer(app, threadId);
  return {
    wrap: (base) => (model, context, options) => {
      if (!warmupsStopped && app.config.cacheWarmingEnabled) {
        warmupsStopped = stopIdleWarmups(app, threadId);
      }
      toolWait.stop();
      const cacheRetention =
        options?.cacheRetention ??
        (app.config.cacheWarmingEnabled ? CACHE_RETENTION : undefined);
      lastRequest = {
        model,
        context: { ...context, messages: [...context.messages] },
        ...(options?.reasoning ? { reasoning: options.reasoning } : undefined),
        ...(cacheRetention ? { cacheRetention } : undefined),
        startedAtMs: Date.now(),
      };
      return base(
        model,
        context,
        cacheRetention ? { ...options, cacheRetention } : options,
      );
    },
    record: async (message) => {
      const request = lastRequest;
      lastRequest = undefined;
      await warmupsStopped;
      if (!app.config.cacheWarmingEnabled || !request) {
        return;
      }
      try {
        await toolWait.record(request, message);
      } catch (error) {
        logWarn("cache_warming.tool_wait.record_failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      }
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        return;
      }
      lastCall = { request, message };
      if (idleEnded && message.stopReason !== "stop") {
        return;
      }
      idleEnded = message.stopReason !== "stop";
      try {
        await recordModelCall(
          app,
          threadId,
          turn,
          definitionsSource,
          request,
          message,
          message.stopReason === "stop" ? "reply" : undefined,
        );
      } catch (error) {
        logWarn("cache_warming.model_call.record_failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      }
    },
    toolsReturned: toolWait.toolsReturned,
    answerToolEnded: (toolName) => {
      answerToolEnding = ANSWER_TOOL_ENDINGS[toolName];
    },
    stop: async () => {
      try {
        await toolWait.end(answerToolEnding !== undefined);
      } catch (error) {
        logWarn("cache_warming.tool_wait.record_failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      }
      if (!answerToolEnding || !lastCall) return;
      try {
        await recordModelCall(
          app,
          threadId,
          turn,
          definitionsSource,
          lastCall.request,
          lastCall.message,
          answerToolEnding,
        );
      } catch (error) {
        logWarn("cache_warming.model_call.record_failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
