import type { AppContext } from "@/app/context-types";
import type { BotConfig } from "@/chat/config";
import type { Message } from "chat";
import { asc, eq } from "drizzle-orm";
import {
  hydrateThreadMessages,
  persistThreadMessageWindow,
  toStoredThreadMessage,
} from "@/threads/messages";
import { loadThreadContextTrimFloor } from "@/threads/actions/thread-context";
import { fetchSlackThreadBackfill } from "@/chat/slack/turn/backfill-messages";
import { trimThreadMessages } from "@/threads/thread-memory";
import { listSlackFiles } from "@/chat/slack/attachments";
import { ensureSlackThreadMessageActors } from "@/chat/identities/message-actor";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { lookupSlackUser } from "@/chat/slack/user";
import { coerceThreadState } from "@/threads/thread-state";
import type { EngineContext } from "@/core/engine-context";
import type { TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { inputMessageId } from "@/turn-records/input-message";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";
import { readsFirstTurnInputs } from "@/turn-records/requester";

type BackfillApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "config"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

const RECENT_MESSAGE_LIMIT = 50;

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

async function* slackRecentMessages(
  app: Pick<AppContext, "slackAdapter">,
  slackThreadId: string,
): AsyncGenerator<Message> {
  const page = await app
    .slackAdapter()
    .fetchMessages(slackThreadId, { limit: RECENT_MESSAGE_LIMIT });
  yield* [...page.messages].reverse();
}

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

export async function seedSlackThreadMessages(
  { executor, app }: Pick<EngineContext, "executor"> & { app: BackfillApp },
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  inputs: readonly Pick<TurnInputRecord, "inputId" | "payload">[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  const { threadId } = turn;
  const record = await app.stores.threads.get({ threadId });
  const location = record?.location;
  const teamId =
    record?.destination?.platform === "slack"
      ? record.destination.teamId
      : undefined;
  if (location?.provider !== "slack" || !location.threadTs || !teamId) return;

  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(app, { conversation: thread, threadId });
  const inputIds = new Set(inputs.map(inputMessageId));
  if (
    thread.historyFromSeq !== undefined ||
    thread.messages.some((message) => !inputIds.has(message.id))
  ) {
    return;
  }
  const first = await firstSlackInput({ executor }, turn.turnId);
  if (!first) return;
  const firstSentAtMs = first.sentAt.getTime();
  const firstSource = inputSource(first.source);
  const firstTs =
    firstSource.kind === "slack" ? firstSource.messageTs : undefined;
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
  const before = seeded.filter(
    ({ message }) =>
      message.createdAtMs < firstSentAtMs ||
      (message.createdAtMs === firstSentAtMs &&
        firstTs !== undefined &&
        message.id < firstTs),
  );
  await app.stores.events.append(
    threadId,
    before.map(({ message }) => {
      const { createdAtMs, ...stored } = toStoredThreadMessage(message);
      return {
        idempotencyKey: `message:${stored.messageId}`,
        createdAtMs,
        data: { type: "message" as const, ...stored },
      };
    }),
  );
  await listSlackFiles(
    app,
    threadId,
    before.flatMap(({ attachments }) => attachments),
  );
}

export async function trimSlackThreadMessages(
  { executor, app }: Pick<EngineContext, "executor"> & { app: BackfillApp },
  bot: Pick<BotConfig, "contextWindowTokens" | "fastModelId" | "name">,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  inputs: readonly Pick<TurnInputRecord, "inputId" | "payload">[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) return;
  if (!(await firstSlackInput({ executor }, turn.turnId))) return;
  const { threadId } = turn;
  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(app, { conversation: thread, threadId });
  const trimmed = await trimThreadMessages(thread, bot, () =>
    loadThreadContextTrimFloor(app, { threadId, turnId: turn.turnId }),
  );
  if (trimmed && thread.historyFromSeq !== undefined) {
    await persistThreadMessageWindow(app, {
      threadId,
      historyFromSeq: thread.historyFromSeq,
    });
  }
}
