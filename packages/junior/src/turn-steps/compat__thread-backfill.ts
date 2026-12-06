// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's Slack Turn seeds a thread that it has no
// Messages for with the thread's Slack messages, such as an app's alert that
// a person mentions Junior under. The thread-context block shows them. Core
// does the same on the step that reads the Turn's first inputs.
import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { asc, eq } from "drizzle-orm";
import {
  appendConversationMessages,
  hydrateConversationMessages,
} from "@/chat/conversations/messages";
import { fetchThreadBackfill } from "@/chat/runtime/turn-preparation";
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

// The Chat SDK's Slack thread messages, newest first, as main's
// `thread.messages` reads them.
async function* slackThreadMessages(
  app: Pick<AppContext, "slackAdapter">,
  threadId: string,
): AsyncGenerator<Message> {
  const adapter = app.slackAdapter();
  let cursor: string | undefined;
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- A page names the next.
    const page = await adapter.fetchMessages(threadId, {
      cursor,
      direction: "backward",
    });
    yield* [...page.messages].reverse();
    if (!page.nextCursor || page.messages.length === 0) return;
    cursor = page.nextCursor;
  }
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
  const [first] = await executor
    .db()
    .select({
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(asc(juniorTurnInbox.sentAt))
    .limit(1);
  // As main, only a Turn of a Slack message seeds: a dispatched Turn, such
  // as a child Thread's, does not. Only Slack ingress writes `slackChannel`.
  if (!first || !turnInputPayloadSchema.parse(first.payload).slackChannel) {
    return;
  }
  const firstSentAtMs = first.sentAt.getTime();
  const firstSource = inputSource(first.source);
  const firstTs =
    firstSource.kind === "slack" ? firstSource.messageTs : undefined;
  // The fetch reads the workspace's installation token, as main's Slack
  // Turn runs under its workspace's installation.
  const threadId = `slack:${location.channelId}:${location.threadTs}`;
  const seeded = await runWithSlackInstallation(app, {
    adapter: app.slackAdapter(),
    installation: { teamId },
    task: () =>
      fetchThreadBackfill(slackThreadMessages(app, threadId), (messages) =>
        ensureSlackThreadMessageActors(messages, teamId, (team, userId) =>
          lookupSlackUser(app, team, userId),
        ),
      ),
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
