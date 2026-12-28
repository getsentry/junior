import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  createCacheWarmingRecorder,
  type CacheWarmingRecorder,
} from "@/chat/cache-warming/recorder";
import { ANSWER_TOOL_ENDINGS } from "@/chat/cache-warming/warmup";
import type { ListToolDefinitions } from "@/chat/tool-runtime/types";
import { mapBounded } from "@/fan-out";
import { isPersonSource } from "@/threads/kind-behavior";
import type { EngineContext } from "@/core/engine-context";
import type { ModelClient, SendModelRequest } from "@/core/model/client";
import type { AfterCallInput, ToolCallEnd } from "@/core/tool";
import type { ClaimedTurn } from "@/core/turn/state";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { readTurnThread } from "@/turn-records/turn-behavior";
import { turnPromptPlatform } from "./turn-prompt-platform";

export type WrapModelSend = (send: SendModelRequest) => SendModelRequest;

export type ModelClientFactory = (wrapSend: WrapModelSend) => ModelClient;

export type TurnCacheWarming = {
  client: ModelClient;
  afterCall: (input: AfterCallInput, end: ToolCallEnd) => void;
  afterReply: (messages: Message[]) => void;
  afterTextStop: (next: "complete" | "continue") => void;
  close: () => Promise<void>;
};

export function cacheWarmingWake(
  deps: Pick<EngineContext, "executor"> & { app: EngineAppContext },
  clientWith: ModelClientFactory,
  listToolDefinitions: ListToolDefinitions,
) {
  const recorders = new Map<string, CacheWarmingRecorder>();
  return {
    turn: async (turn: ClaimedTurn): Promise<TurnCacheWarming> => {
      const recorder =
        recorders.get(turn.turnId) ??
        (await startRecorder(deps, turn, listToolDefinitions));
      recorders.set(turn.turnId, recorder);
      const client = clientWith(recorder.wrap);
      let answered = false;
      let textStop: AssistantMessage | undefined;
      const recordTextStop = async () => {
        const message = textStop;
        textStop = undefined;
        if (message) await recorder.record(message);
      };
      return {
        client: {
          complete: async (request, signal) => {
            await recordTextStop();
            const reply = await client.complete(request, signal);
            if (reply.message.stopReason === "stop") {
              textStop = reply.message;
            } else {
              await recorder.record(reply.message);
            }
            return reply;
          },
        },
        afterCall: ({ call, returned }, { result }) => {
          if (returned && !result.isError && ANSWER_TOOL_ENDINGS[call.name]) {
            recorder.answerToolEnded(call.name);
            answered = true;
          }
        },
        afterReply: (messages) => {
          if (messages.at(-1)?.role === "toolResult") recorder.toolsReturned();
        },
        afterTextStop: (next) => {
          if (next === "continue") textStop = undefined;
        },
        close: async () => {
          await recordTextStop();
          if (!answered) return;
          recorders.delete(turn.turnId);
          await recorder.stop();
        },
      };
    },
    stop: async () => {
      await mapBounded(recorders.values(), (recorder) => recorder.stop());
    },
  };
}

async function startRecorder(
  deps: Pick<EngineContext, "executor"> & { app: EngineAppContext },
  turn: ClaimedTurn,
  listToolDefinitions: ListToolDefinitions,
): Promise<CacheWarmingRecorder> {
  const source = await findTurnRequesterSource(deps, turn);
  const { location, behavior } = await readTurnThread(deps, turn, {
    source,
  });
  return createCacheWarmingRecorder(
    deps.app,
    turn.threadId,
    {
      userActor: source ? isPersonSource(source) : false,
      idleNeedsPendingWork: behavior.idleNeedsPendingWork,
    },
    {
      platform: turnPromptPlatform(location, behavior.promptMode),
      list: listToolDefinitions,
    },
  );
}
