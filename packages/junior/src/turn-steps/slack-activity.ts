// Saves a Slack Turn's channel facts on its Conversation: the Location,
// Destination and visibility that the prompt layout, the tools and the model
// settings read, and its Slack Actor, which gives a new root its root Actor.
// Main's Slack Turn saves them when it starts. Core intake takes no
// Conversation lock, so the step saves them.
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

/**
 * Saves the channel facts of the Turn's newest Slack input, as main's Slack
 * Turn saves its newest message's: earlier batched messages add only text.
 * It runs before each step, and a second run writes the same facts.
 */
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
  // Only Slack ingress writes `slackChannel`.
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
    // As main's Turn record (chat/task-execution/turn-cursor.ts
    // recordConversationActivityMetadata): only the first Actor becomes the
    // root Actor.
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

/**
 * Joins the Slack thread of each input that the step reads, so a reply with
 * no mention, such as `stop`, reaches Junior. Main's Slack Turn joins its
 * thread when it starts (chat/providers/slack/runtime.ts:766), not at intake.
 */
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
