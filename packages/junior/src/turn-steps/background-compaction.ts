import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { BotConfig } from "@/chat/config";
import type { ThreadPrivacy } from "@/records/thread-values";
import { logWarn } from "@/chat/logging";
import type { PiMessage } from "@/core/model/pi-messages";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import {
  requestBackgroundCompaction,
  requestDistillation,
  SNAPSHOT_TTL_MS,
  type BackgroundRequestPrefix,
} from "@/chat/compaction/background-compaction";
import type { BackgroundCompactionQueue } from "@/chat/compaction/background-compaction-queue";
import {
  getAgentBackgroundCompactionMarkTokens,
  getAgentIdleCompactionMarkTokens,
} from "@/chat/pi/context-budget";
import type { EngineContext } from "@/core/engine-context";
import { loadAgentHistory } from "@/core/history/read";
import { findRefusedReplySeqs } from "@/delivery/reply-failed";
import type { ModelCallRequest } from "@/core/turn/advance";
import type { TurnEndReport } from "@/core/turn/end-report";

export type TurnBackgroundCompactionDeps = {
  app: Pick<BaseContext, "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext &
    GatewayProvidersContext;
  bot: Pick<BotConfig, "contextWindowTokens">;
  queue: BackgroundCompactionQueue | undefined;
};

export type TurnEndCompactionDeps = TurnBackgroundCompactionDeps & {
  app: Pick<BaseContext, "config">;
};

type TurnRequestPrefix = BackgroundRequestPrefix & {
  threadPrivacy: ThreadPrivacy;
  modelId: string;
};

function prefixKey(turnId: string): string {
  return `junior:turn-request-prefix:${turnId}`;
}

function requestPrefix(
  request: Pick<ModelCallRequest, "baseSystemPrompt" | "model" | "tools">,
): TurnRequestPrefix {
  return {
    threadPrivacy: request.model.recordContent ? "public" : "private",
    modelId: request.model.id,
    systemPrompt: request.baseSystemPrompt,
    thinkingLevel:
      request.model.reasoning === "none" ? "off" : request.model.reasoning,
    tools: request.tools.map((tool) => ({ ...tool, label: tool.name })),
  };
}

async function requestWithPrefix(
  { app, queue }: Pick<TurnBackgroundCompactionDeps, "app" | "queue">,
  threadId: string,
  history: PiMessage[],
  { threadPrivacy, modelId, ...prefix }: TurnRequestPrefix,
  markTokens: number,
): Promise<void> {
  await requestBackgroundCompaction(app, {
    threadId,
    threadPrivacy,
    modelId,
    markTokens,
    queue,
    history,
    prefix: () => prefix,
  });
}

export async function requestBeforeModelCall(
  deps: TurnBackgroundCompactionDeps,
  turn: { threadId: string; turnId: string },
  request: ModelCallRequest,
  { compacted }: { compacted: boolean },
): Promise<void> {
  if (!deps.queue) {
    return;
  }
  const prefix = requestPrefix(request);
  try {
    await deps.app.state.set(
      prefixKey(turn.turnId),
      JSON.parse(JSON.stringify(prefix)),
      SNAPSHOT_TTL_MS,
    );
  } catch (error) {
    logWarn("context_compaction.background.request_failed", {
      "error.type": error instanceof Error ? error.name : typeof error,
    });
  }
  if (
    compacted ||
    !request.history.some((entry) => entry.turnId === turn.turnId)
  ) {
    return;
  }
  const { historyVersion, replacementSeq } = request;
  if (
    await requestDistillation(deps.app, deps.queue, {
      duringTurn: true,
      entries: request.history,
      historyVersion,
      modelId: prefix.modelId,
      replacementSeq,
      threadId: turn.threadId,
    })
  ) {
    return;
  }
  await requestWithPrefix(
    deps,
    turn.threadId,
    request.history.map((entry) => entry.message),
    prefix,
    getAgentBackgroundCompactionMarkTokens(
      prefix.modelId,
      deps.bot.contextWindowTokens,
    ),
  );
}

function turnEndMarkTokens(
  { app, bot }: TurnEndCompactionDeps,
  modelId: string,
): number {
  const { cacheWarmingEnabled, idleCompactionEnabled } = app.config;
  const mark =
    cacheWarmingEnabled && idleCompactionEnabled
      ? getAgentIdleCompactionMarkTokens
      : getAgentBackgroundCompactionMarkTokens;
  return mark(modelId, bot.contextWindowTokens);
}

export async function requestAfterTurnEnded(
  deps: TurnEndCompactionDeps,
  { executor }: Pick<EngineContext, "executor">,
  { threadId, outcome, turnId }: TurnEndReport,
): Promise<void> {
  if (!deps.queue || outcome === "cancelled") {
    return;
  }
  const agentHistory = await loadAgentHistory(
    { executor },
    threadId,
    await findRefusedReplySeqs({ executor }, threadId),
  );
  const messages = agentHistory.entries
    .filter((entry) => entry.turnId === turnId)
    .map((entry) => entry.message);
  let at = messages.length - 1;
  while (at >= 0 && messages[at]!.role !== "assistant") {
    at -= 1;
  }
  const reply = messages[at];
  if (reply?.role !== "assistant") {
    return;
  }
  const answered = new Set(
    messages
      .slice(at + 1)
      .flatMap((message) =>
        message.role === "toolResult" ? [message.toolCallId] : [],
      ),
  );
  if (
    reply.content.some(
      (block) => block.type === "toolCall" && !answered.has(block.id),
    )
  ) {
    return;
  }
  if (
    await requestDistillation(deps.app, deps.queue, {
      ...agentHistory,
      duringTurn: false,
      modelId: reply.model,
      threadId,
    })
  ) {
    return;
  }
  const saved = await deps.app.state.get<TurnRequestPrefix>(prefixKey(turnId));
  if (saved) {
    await requestWithPrefix(
      deps,
      threadId,
      [reply],
      saved,
      turnEndMarkTokens(deps, saved.modelId),
    );
    return;
  }
  await requestBackgroundCompaction(deps.app, {
    threadId,
    threadPrivacy: undefined,
    modelId: reply.model,
    markTokens: turnEndMarkTokens(deps, reply.model),
    queue: deps.queue,
    history: [reply],
    prefix: () => undefined,
  });
}
