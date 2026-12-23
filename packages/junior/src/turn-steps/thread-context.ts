import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { hydrateThreadMessages } from "@/threads/messages";
import { buildTurnThreadContext } from "@/turn-steps/thread-context-text";
import { agentModelAcceptsImages } from "@/turn-steps/vision-context";
import { coerceThreadState } from "@/threads/thread-state";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import type { EngineContext } from "@/core/engine-context";
import { isNoticeMessage } from "@/delivery/turn-notices";
import { findFailedUnreadInputs } from "@/core/turn/inbox";
import {
  inputMessageId,
  isPersonMessageId,
} from "@/turn-records/input-message";
import { readsFirstTurnInputs } from "@/turn-records/requester";

const THREAD_CONTEXT_TIMEOUT_MS = 15_000;

async function loadThreadContext(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">;
  },
  botName: string,
  { turn, history, inputs }: PromptBuildContext,
): Promise<string | undefined> {
  if (!(await readsFirstTurnInputs(deps, turn, inputs))) return undefined;
  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(deps.app, {
    conversation: thread,
    threadId: turn.threadId,
  });
  const failed = new Set(
    (await findFailedUnreadInputs(deps, turn.threadId)).map(inputMessageId),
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
    canViewImages: agentModelAcceptsImages(deps.app.config.bot),
    conversation: thread,
    threadId: turn.threadId,
    excludeMessageIds: thread.messages
      .filter(
        (message) =>
          (isPersonMessageId(message.id) && !failed.has(message.id)) ||
          isNoticeMessage(message),
      )
      .map((message) => message.id),
    hasHistory: history.length > 0,
    turnId: turn.turnId,
  });
}

export function threadContextFragment(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">;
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
