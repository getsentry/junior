// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's Slack Turn seeds a thread that it has no
// Messages for with the thread's Slack messages, such as an app's alert that
// a person mentions Junior under, then trims a large thread's Message window.
// Core does the same on the step that reads the Turn's first inputs.
import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { Message } from "chat";
import { asc, eq } from "drizzle-orm";
import {
  appendConversationMessages,
  hydrateConversationMessages,
  persistConversationMessageWindow,
} from "@/conversations/messages";
import { loadThreadContextTrimFloor } from "@/conversations/thread-context";
import { fetchSlackThreadBackfill } from "@/chat/runtime/turn-preparation";
import { trimConversationMessages } from "@/chat/services/conversation-memory";
import { loadConversationVisionCache } from "@/chat/slack/vision-cache";
import { isVisionEnabled } from "@/chat/slack/vision-context";
import { ensureSlackThreadMessageActors } from "@/chat/services/message-actor-identity";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { lookupSlackUser } from "@/chat/slack/user";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import type { EngineContext } from "@/core/engine-context";
import type { TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { compat__personMessageId } from "./compat__message-id";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";
import { readsFirstTurnInputs } from "./requester";

const RECENT_MESSAGE_LIMIT = 50;

// The Chat SDK's Slack thread messages, newest first, as main's
// `thread.messages` reads them.
async function* slackThreadMessages(
  app: Pick<AppContext, "slackAdapter">,
  slackThreadId: string,
): AsyncGenerator<Message> {
  const adapter = app.slackAdapter();
  let cursor: string | undefined;
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- A page names the next.
    const page = await adapter.fetchMessages(slackThreadId, {
      cursor,
      direction: "backward",
    });
    yield* [...page.messages].reverse();
    if (!page.nextCursor || page.messages.length === 0) return;
    cursor = page.nextCursor;
  }
}

// Main's `thread.refresh()` and `recentMessages` after a failed or empty
// thread read: one page of the thread's 50 newest messages, newest first.
// A failed refresh leaves main only the Turn's own message, which the seed
// drops.
async function* slackRecentMessages(
  app: Pick<AppContext, "slackAdapter">,
  slackThreadId: string,
): AsyncGenerator<Message> {
  const page = await app
    .slackAdapter()
    .fetchMessages(slackThreadId, { limit: RECENT_MESSAGE_LIMIT });
  yield* [...page.messages].reverse();
}

// The first input of the Turn, when it is a Slack message. As main, only a
// Turn of a Slack message seeds and trims: a dispatched Turn, such as a
// child Thread's, does not. Only Slack ingress writes `slackChannel`.
async function firstSlackInput(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
) {
  const [first] = await executor
    .db()
    .select({
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt))
    .limit(1);
  return first && turnInputPayloadSchema.parse(first.payload).slackChannel
    ? first
    : undefined;
}

/**
 * Saves the Slack thread's messages from before the Turn's first inputs as
 * Messages, as main's Slack Turn does when the thread has none yet.
 */
export async function compat__seedSlackThreadMessages(
  { executor, app }: Pick<EngineContext, "executor"> & { app: AppContext },
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly Pick<TurnInputRecord, "inputId" | "payload">[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  const { conversationId } = turn;
  const record = await app.stores.conversations.get({ conversationId });
  const location = record?.location;
  const teamId =
    record?.destination?.platform === "slack"
      ? record.destination.teamId
      : undefined;
  if (location?.provider !== "slack" || !location.threadTs || !teamId) return;

  const conversation = coerceThreadConversationState(undefined);
  await hydrateConversationMessages(app, { conversation, conversationId });
  const inputIds = new Set(inputs.map(compat__personMessageId));
  if (
    conversation.historyFromSeq !== undefined ||
    conversation.messages.some((message) => !inputIds.has(message.id))
  ) {
    return;
  }
  const first = await firstSlackInput({ executor }, turn.turnId);
  if (!first) return;
  const firstSentAtMs = first.sentAt.getTime();
  const firstSource = inputSource(first.source);
  const firstTs =
    firstSource.kind === "slack" ? firstSource.messageTs : undefined;
  // The fetch reads the workspace's installation token, as main's Slack
  // Turn runs under its workspace's installation.
  const slackThreadId = `slack:${location.channelId}:${location.threadTs}`;
  const resolveActors = (messages: Message[]) =>
    ensureSlackThreadMessageActors(messages, teamId, (team, userId) =>
      lookupSlackUser(app, team, userId),
    );
  const seeded = await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId },
    task: async () => {
      const fetched = await fetchSlackThreadBackfill(
        slackThreadMessages(app, slackThreadId),
        resolveActors,
      );
      return fetched.length > 0
        ? fetched
        : await fetchSlackThreadBackfill(
            slackRecentMessages(app, slackThreadId),
            resolveActors,
          );
    },
  });
  // As main, a message sent in the same millisecond orders by its ts.
  conversation.messages = seeded.filter(
    (message) =>
      message.createdAtMs < firstSentAtMs ||
      (message.createdAtMs === firstSentAtMs &&
        firstTs !== undefined &&
        message.id < firstTs),
  );
  await appendConversationMessages(app.stores.events, {
    conversation,
    conversationId,
  });
}

/**
 * Drops the oldest Messages of a large thread from the Message window that
 * main's readers load, as main's Slack Turn does once its Messages are saved.
 */
export async function compat__trimSlackThreadMessages(
  { executor, app }: Pick<EngineContext, "executor"> & { app: AppContext },
  bot: Pick<
    BotConfig,
    "contextWindowTokens" | "fastModelId" | "userName" | "visionModelId"
  >,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  inputs: readonly Pick<TurnInputRecord, "inputId" | "payload">[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  if (!(await firstSlackInput({ executor }, turn.turnId))) return;
  const { conversationId } = turn;
  const conversation = coerceThreadConversationState(undefined);
  // Image summaries count toward the size, as in main's estimate.
  if (isVisionEnabled(bot)) {
    conversation.vision = await loadConversationVisionCache(
      app,
      conversationId,
    );
  }
  await hydrateConversationMessages(app, { conversation, conversationId });
  const trimmed = await trimConversationMessages(conversation, bot, () =>
    loadThreadContextTrimFloor(app, conversationId),
  );
  if (trimmed && conversation.historyFromSeq !== undefined) {
    await persistConversationMessageWindow(app, {
      conversationId,
      historyFromSeq: conversation.historyFromSeq,
    });
  }
}
