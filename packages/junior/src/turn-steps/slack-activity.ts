// Saves a Slack Turn's channel facts on its Conversation: the Location,
// Destination and visibility that the prompt layout, the tools and the model
// settings read. Main's Slack Turn saves them when it starts. Core intake
// takes no Conversation lock, so the step saves them.
import { desc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createSlackDestination } from "@/chat/destination";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "./input-payload";

/**
 * Saves the channel facts of the Turn's newest Slack input, as main's Slack
 * Turn saves its newest message's: earlier batched messages add only text.
 * It runs before each step, and a second run writes the same facts.
 */
export async function recordSlackActivity(
  { executor, app }: Pick<EngineContext, "executor"> & { app: AppContext },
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
    .map((row) => ({
      ...row,
      slackChannel: turnInputPayloadSchema.parse(row.payload).slackChannel,
    }))
    .find((row) => row.slackChannel);
  if (!newest?.slackChannel) return;
  const source = newest.source.kind === "slack" ? newest.source : undefined;
  const destination = source && createSlackDestination(source);
  if (!destination) throw new Error("Slack input has no Slack Destination");
  const { slackChannel } = newest;
  await app.stores.conversations.recordActivity({
    activityAtMs: newest.sentAt.getTime(),
    channelName: slackChannel.name,
    conversationId: turn.conversationId,
    destination,
    sessionSource: source,
    source: "slack",
    visibility: slackChannel.visibility,
  });
}
