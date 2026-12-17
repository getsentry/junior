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
import { findFailedUnreadInputs } from "@/core/turn/inbox";
import {
  compat__isPersonMessageId,
  compat__personMessageId,
} from "./compat__message-id";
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
  const thread = coerceThreadState(undefined);

  thread.vision = await loadThreadVisionCache(deps.app, turn.threadId);
  await hydrateThreadMessages(deps.app, {
    conversation: thread,
    threadId: turn.threadId,
  });
  const failed = new Set(
    (await findFailedUnreadInputs(deps, turn.threadId)).map(
      compat__personMessageId,
    ),
  );
  thread.messages = thread.messages.map((message) =>
    failed.has(message.id)
      ? {
          ...message,
          meta: {
            ...message.meta,
            replied: false,
            skippedReason: "reply failed",
          },
        }
      : message,
  );
  return await buildTurnThreadContext(deps.app, {
    assistantName: botName,
    conversation: thread,
    threadId: turn.threadId,
    excludeMessageIds: thread.messages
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
