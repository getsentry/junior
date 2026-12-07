// The thread context of a core Turn in a Slack thread: main's
// `<thread-context>` block of the thread's Messages that did not mention
// Junior, one user message after the Turn context of the step that reads the
// Turn's first inputs.
// Slack intake saves those Messages; the agent history does not hold them.
import type { AppContext } from "@/app/context-types";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import { buildTurnThreadContext } from "@/chat/slack/thread-context";
import { loadConversationVisionCache } from "@/chat/slack/vision-cache";
import { coerceThreadConversationState } from "@/chat/state/conversation";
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

// Bounds a stuck read of the Conversation's Messages.
const THREAD_CONTEXT_TIMEOUT_MS = 15_000;

async function loadThreadContext(
  deps: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "state" | "stores">;
  },
  botName: string,
  { turn, history, inputs }: PromptBuildContext,
): Promise<string | undefined> {
  if (!(await readsFirstTurnInputs(deps, turn, inputs))) return undefined;
  const conversation = coerceThreadConversationState(undefined);

  // The step's vision hook saved the thread's image summaries.
  conversation.vision = await loadConversationVisionCache(
    deps.app,
    turn.conversationId,
  );
  await hydrateConversationMessages(deps.app, {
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
    // A core input is in the agent history, from this Turn or an earlier
    // one, unless its Turn failed before it saved a model request.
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

/**
 * The fragment of a Slack thread's context, which goes after the Turn
 * context. As main, only the step that reads the Turn's first inputs gets
 * it: a later step's input arrives in the running Turn, and its history
 * holds the block.
 */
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
