import type { StateAdapter } from "chat";
import { desc, eq } from "drizzle-orm";
import { toStoredSlackActor } from "@/chat/actor";
import { createSlackDestination } from "@/chat/destination";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";
import type { TurnContextDeps } from "./turn-context";
import { inputSource } from "./input-source";

export async function recordSlackActivity(
  { executor, app }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<void> {
  const rows = await executor
    .db()
    .select({
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(desc(juniorTurnInbox.sentAt), desc(juniorTurnInbox.createdAt));
  const newest = rows
    .map((row) => {
      const payload = turnInputPayloadSchema.parse(row.payload);
      return {
        ...row,
        actor: payload.actor,
        slackChannel: payload.slackChannel,
      };
    })
    .find((row) => row.slackChannel);
  if (!newest?.slackChannel) return;
  const stored = inputSource(newest.source);
  const source = stored.kind === "slack" ? stored : undefined;
  const destination = source && createSlackDestination(source);
  if (!destination) throw new Error("Slack input has no Slack Destination");
  const { slackChannel } = newest;
  await app.stores.conversations.recordActivity({
    ...(newest.actor.platform === "slack"
      ? { actor: toStoredSlackActor(newest.actor) }
      : undefined),
    activityAtMs: newest.sentAt.getTime(),
    channelName: slackChannel.name,
    conversationId: turn.conversationId,
    destination,
    sessionSource: source,
    source: "slack",
    visibility: slackChannel.visibility,
  });
}

export async function joinSlackThreads(
  state: StateAdapter,
  inputs: readonly Pick<UnreadInput, "source">[],
): Promise<void> {
  const slackThreadIds = new Set<string>();
  for (const input of inputs) {
    const source = inputSource(input.source);
    if (source.kind === "slack" && source.threadTs) {
      slackThreadIds.add(`slack:${source.channelId}:${source.threadTs}`);
    }
  }
  for (const slackThreadId of slackThreadIds) {
    // oxlint-disable-next-line no-await-in-loop -- One thread in practice.
    await state.subscribe(slackThreadId);
  }
}
