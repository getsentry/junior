// Main's cache warming recorder (chat/agent/index.ts:1084) on core Turns.
// Main makes one recorder per run slice, so core makes one per Turn per
// wake. A later wake gets a tool wait through the stored wait. An answer
// tool that a later wake ends is a cost gap: its recorder does not see the
// earlier one.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { AppContext } from "@/app/context-types";
import {
  createCacheWarmingRecorder,
  type CacheWarmingRecorder,
} from "@/chat/cache-warming/recorder";
import { ANSWER_TOOL_ENDINGS } from "@/chat/cache-warming/warmup";
import { mapBounded } from "@/fan-out";
import { isPersonSource } from "@/conversations/kind-behavior";
import type { EngineContext } from "@/core/engine-context";
import type { ModelClient, SendModelRequest } from "@/core/model/client";
import type { AfterCallInput, ToolCallEnd } from "@/core/tool";
import type { ClaimedTurn } from "@/core/turn/state";
import { findTurnRequesterSource } from "./requester";
import { readTurnConversation, turnPromptPlatform } from "./turn-behavior";

/** Wraps the function that sends a model request, such as to record it. */
export type WrapModelSend = (send: SendModelRequest) => SendModelRequest;

/** Builds a model client whose requests go through `wrapSend`. */
export type ModelClientFactory = (wrapSend: WrapModelSend) => ModelClient;

/** The cache warming of one Turn in one wake. */
export type TurnCacheWarming = {
  /** Records each request and its reply, as main's run does. */
  client: ModelClient;
  /** Marks a returned answer tool call, which ends the Turn. */
  afterCall: (input: AfterCallInput, end: ToolCallEnd) => void;
  /** Marks that the tools of the last request returned. */
  afterReply: (messages: Message[]) => void;
  /** Takes the step's text stop decision, which can continue the Turn. */
  afterTextStop: (next: "complete" | "continue") => void;
  /**
   * Ends the step. A step that an answer tool ended records that ending
   * now, before the Turn ends and the next Turn can record its own.
   */
  close: () => Promise<void>;
};

/**
 * The cache warming recorders of one wake, one per Turn. Call `stop` when
 * the wake ends, as main stops its recorder when its run ends.
 */
export function compat__cacheWarmingWake(
  deps: Pick<EngineContext, "executor"> & { app: AppContext },
  clientWith: ModelClientFactory,
) {
  const recorders = new Map<string, CacheWarmingRecorder>();
  return {
    turn: async (turn: ClaimedTurn): Promise<TurnCacheWarming> => {
      const recorder =
        recorders.get(turn.turnId) ?? (await startRecorder(deps, turn));
      recorders.set(turn.turnId, recorder);
      const client = clientWith(recorder.wrap);
      let answered = false;
      // A text stop starts the idle period, so it waits for the step's text
      // stop decision: a gated Turn's answer reminder continues after it.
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
          // Main's rule (chat/agent/index.ts:1309): an answer tool call that
          // returned with no error ends the run.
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
  deps: Pick<EngineContext, "executor"> & { app: AppContext },
  turn: ClaimedTurn,
): Promise<CacheWarmingRecorder> {
  // A Turn can have no inputs, such as one that supersedes another first.
  const source = await findTurnRequesterSource(deps, turn);
  const { location, behavior, toolList } = await readTurnConversation(
    deps,
    turn,
    {
      source,
    },
  );
  return createCacheWarmingRecorder(
    deps.app,
    turn.conversationId,
    {
      // Main: a person's own Turn (chat/agent/index.ts:1088). Slack and web
      // input, a person's Sources, always has a user Actor.
      userActor: source ? isPersonSource(source) : false,
      idleNeedsPendingWork: behavior.idleNeedsPendingWork,
      engine: "core",
    },
    {
      platform: turnPromptPlatform(location, behavior.promptMode),
      toolList,
    },
  );
}
