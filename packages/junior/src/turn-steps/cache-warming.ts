// Idle cache warming of core Turns: main's recorder
// (`chat/cache-warming/recorder.ts`) sees the requests and answer tools of
// each Turn that a wake runs. It keeps the last request in memory, so an
// answer tool that runs in a later wake than its request loses only the
// warming of that idle period.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AppContext } from "@/app/context-types";
import {
  createCacheWarmingRecorder,
  type CacheWarmingRecorder,
} from "@/chat/cache-warming/recorder";
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { isAnswerToolName } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import type { ModelClient } from "@/core/model/client";
import type { StepTools } from "@/core/tool";
import type { ClaimedTurn } from "@/core/turn/state";
import { readTurnPromptKey } from "./prompt";

/** The cache warming of the Turns that one wake runs. */
export type WakeCacheWarming = {
  /** Wraps the steps' model client, so the recorder sees each request. */
  client(base: ModelClient): ModelClient;
  /** Gives a step's tools, which tell the recorder about the tool calls. */
  step(turn: ClaimedTurn, tools: StepTools): Promise<StepTools>;
  /** Ends the recording. Call it when the wake ends. */
  stop(): Promise<void>;
};

type RecordedTurn = {
  turnId: string;
  recorder: CacheWarmingRecorder;
  /** A text reply that is recorded after its step commits. */
  reply?: AssistantMessage;
};

/** Creates the cache warming of one wake of the Conversation. */
export function wakeCacheWarming(
  deps: Pick<EngineContext, "executor"> & { app: AppContext },
  conversationId: string,
): WakeCacheWarming {
  let current: RecordedTurn | undefined;
  const recordReply = async (turn: RecordedTurn) => {
    const { reply } = turn;
    turn.reply = undefined;
    if (reply) await turn.recorder.record(reply);
  };
  const stop = async () => {
    const ended = current;
    current = undefined;
    if (!ended) return;
    await recordReply(ended);
    await ended.recorder.stop();
  };
  return {
    client: (base) => ({
      complete: async (request, signal) => {
        const turn = current;
        if (!turn) return base.complete(request, signal);
        await recordReply(turn);
        const { model } = request;
        const options = turn.recorder.start(
          resolveGatewayModel(model.id),
          request.context,
          model.reasoning === "none"
            ? undefined
            : { reasoning: model.reasoning },
        );
        const reply = await base.complete(
          options?.cacheRetention
            ? {
                ...request,
                model: { ...model, cacheRetention: options.cacheRetention },
              }
            : request,
          signal,
        );
        // A text reply starts the idle period, which writes the snapshot. As
        // main records after delivery, it waits for the commit, so the reply
        // is not late.
        if (reply.message.stopReason === "stop") {
          turn.reply = reply.message;
        } else {
          await turn.recorder.record(reply.message);
        }
        return reply;
      },
    }),
    step: async (turn, tools) => {
      if (!deps.app.config.cacheWarmingEnabled) return tools;
      if (current?.turnId !== turn.turnId) {
        await stop();
        const { source, behavior, platform } = await readTurnPromptKey(
          deps.executor,
          turn,
        );
        current = {
          turnId: turn.turnId,
          recorder: createCacheWarmingRecorder(
            deps.app,
            conversationId,
            {
              userActor: source ? isPersonSource(source) : false,
              idleNeedsPendingWork: behavior.idleNeedsPendingWork,
            },
            { platform, mode: behavior.promptMode },
          ),
        };
      }
      const recorded = current;
      const { recorder } = recorded;
      const { onTextStop } = tools;
      return {
        ...tools,
        // A gated Turn's answer reminder continues after its text stop, so
        // that stop did not end the Turn. Its next call records the Turn.
        ...(onTextStop
          ? {
              onTextStop: async (reply, signal) => {
                const next = await onTextStop(reply, signal);
                if (next === "continue" && recorded.reply === reply) {
                  recorded.reply = undefined;
                }
                return next;
              },
            }
          : undefined),
        hooks: {
          ...tools.hooks,
          afterCall: async (input) => {
            const end = tools.hooks?.afterCall
              ? await tools.hooks.afterCall(input)
              : { result: input.result };
            // As main: the answer tool's own result ends the Turn.
            if (
              isAnswerToolName(input.call.name) &&
              end.result.endsTurn &&
              !end.result.isError
            ) {
              recorder.answerToolEnded(input.call.name);
            }
            return end;
          },
        },
        afterReply: (messages, signal) => {
          if (messages.at(-1)?.role === "toolResult") recorder.toolsReturned();
          return tools.afterReply(messages, signal);
        },
      };
    },
    stop,
  };
}
