// The thread context of a core Turn in a Slack thread: main's
// `<thread-context>` block of the thread's Messages that did not mention
// Junior, one user message after the Turn context of the Turn's first step.
// Slack intake saves those Messages; the agent history does not hold them.
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import { buildTurnThreadContext } from "@/chat/slack/thread-context";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import { compat__isPersonMessageId } from "./compat__message-id";

// Bounds a stuck read of the Conversation's Messages.
const THREAD_CONTEXT_TIMEOUT_MS = 15_000;

async function loadThreadContext(
  botName: string,
  { turn, history }: PromptBuildContext,
): Promise<string | undefined> {
  const conversation = coerceThreadConversationState(undefined);
  await hydrateConversationMessages({
    conversation,
    conversationId: turn.conversationId,
  });
  return await buildTurnThreadContext({
    assistantName: botName,
    conversation,
    conversationId: turn.conversationId,
    // Every core input is in the agent history, from this Turn or an
    // earlier one.
    excludeMessageIds: conversation.messages
      .map((message) => message.id)
      .filter(compat__isPersonMessageId),
    hasHistory: history.length > 0,
    turnId: turn.turnId,
  });
}

/**
 * The fragment of a Slack thread's context, which goes after the Turn
 * context. As main, only a Turn's first step gets it: a later step's input
 * arrives in the running Turn, and its history holds the block.
 */
export function threadContextFragment(botName: string) {
  return fragment("thread-context", {
    loader: loader("thread-context", (ctx) => loadThreadContext(botName, ctx), {
      timeoutMs: THREAD_CONTEXT_TIMEOUT_MS,
    }),
    enabled: ({ turn, inputs }) => turn.stepSeq === 0 && inputs.length > 0,
    format: (text) =>
      text
        ? { role: "user" as const, content: [{ type: "text" as const, text }] }
        : skip("The thread has no Message for this step"),
  });
}
