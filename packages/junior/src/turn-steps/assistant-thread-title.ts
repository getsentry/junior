// The Slack title of an assistant thread for a core Turn. As main does while
// its Turn runs (chat/runtime/turn-preparation.ts:271 starts the title, and
// chat/providers/slack/turn.ts:1039 sets it), core starts and sets it on the
// step that reads the Turn's first inputs, beside its model request.
import type { AppContext } from "@/app/context-types";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import {
  resolveConversationTitle,
  scheduleConversationTitle,
} from "@/chat/services/conversation-title";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { maybeSyncAssistantTitle } from "@/chat/slack/assistant-thread/title";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { findTurnRequesterSource, readsFirstTurnInputs } from "./requester";

/**
 * Sets the Slack title of the requester's assistant thread to the
 * Conversation title, once per thread. As main reads the message's
 * `thread_ts`, a top-level DM, whose thread is the message itself, is no
 * assistant thread and gets no title. A channel thread gets none either.
 */
export async function syncAssistantThreadTitle(
  { executor, app }: Pick<EngineContext, "executor"> & { app: AppContext },
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly unknown[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  const source = await findTurnRequesterSource({ executor }, turn);
  if (source?.kind !== "slack") return;
  if (!source.threadTs || source.threadTs === source.messageTs) return;
  const { conversationId } = turn;
  const conversation = coerceThreadConversationState(undefined);
  await hydrateConversationMessages(app, { conversation, conversationId });
  scheduleConversationTitle(app, { conversation, conversationId });
  const title = await resolveConversationTitle(app, { conversationId });
  if (!title) return;
  const { channelId, teamId, threadTs } = source;
  await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId },
    task: () =>
      maybeSyncAssistantTitle({
        channelId,
        getSlackAdapter: () => app.slackAdapter(),
        threadTs,
        title,
      }),
  });
}
