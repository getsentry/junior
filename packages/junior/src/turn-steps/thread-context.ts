import type { AppContext } from "@/app/context-types";
import { hydrateThreadMessages } from "@/threads/messages";
import { buildTurnThreadContext } from "@/chat/slack/thread-context";
import { loadThreadVisionCache } from "@/chat/slack/vision-cache";
import { coerceThreadState } from "@/chat/state/thread";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import type { EngineContext } from "@/core/engine-context";
import { compat__isFailureNoticeMessageId } from "@/delivery/compat__turn-ended";
import { compat__markFailedTurnMessages } from "./compat__failed-turn-messages";
import { compat__isPersonMessageId } from "./compat__message-id";
import { readsFirstTurnInputs } from "./requester";

const THREAD_CONTEXT_TIMEOUT_MS = 15_000;

async function loadThreadContext(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "state" | "stores">;
  },
  botName: string,
  { turn, history, inputs }: PromptBuildContext,
): Promise<string | undefined> {
  if (!(await readsFirstTurnInputs(deps, turn, inputs))) return undefined;
  const conversation = coerceThreadState(undefined);

  conversation.vision = await loadThreadVisionCache(
    deps.app,
    turn.conversationId,
  );
  await hydrateThreadMessages(deps.app, {
    conversation,
    conversationId: turn.conversationId,
  });
  const failed = await compat__markFailedTurnMessages(
    deps,
    turn.conversationId,
    conversation,
  );
  return await buildTurnThreadContext(deps.app, {
    assistantName: botName,
    conversation,
    conversationId: turn.conversationId,
    excludeMessageIds: conversation.messages
      .map((message) => message.id)
      .filter(
        (id) =>
          (compat__isPersonMessageId(id) && !failed.has(id)) ||
          compat__isFailureNoticeMessageId(id),
      ),
    hasHistory: history.length > 0,
    turnId: turn.turnId,
  });
}

export function threadContextFragment(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "state" | "stores">;
  },
  botName: string,
) {
  return fragment("thread-context", {
    loader: loader(
      "thread-context",
      (ctx) => loadThreadContext(deps, botName, ctx),
      {
        timeoutMs: THREAD_CONTEXT_TIMEOUT_MS,
      },
    ),
    enabled: (ctx) => ctx.inputs.length > 0,
    format: (text) =>
      text
        ? { role: "user" as const, content: [{ type: "text" as const, text }] }
        : skip("The thread has no Message for this step"),
  });
}
