// A Slack channel or a Space that runs on the other Turn engine than the
// install, through its `turn.engine` configuration value. The engine
// fixture runs both engines' queues with `flippable`, so each input runs on
// the engine of its place.
import { and, asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { getLocationConfigurationService } from "@/chat/runtime/conversation-state";
import {
  juniorConversationEvents,
  juniorSpaceConfigurations,
  juniorTurns,
} from "@/db/schema";
import type { Engine } from "./engine";
import { TEST_BOT_USER_ID, TEST_USER_ID } from "./slack/factories/ids";

const SLACK_TEAM_ID = "T123";
const TURN_ENGINE_KEY = "turn.engine";

/** A second Slack channel of the fixture's workspace. */
export const OTHER_CHANNEL_ID = "C0OTHER";

/** The engine that is not `engine`. */
export const otherEngine = (engine: Engine): Engine =>
  engine === "core" ? "main" : "core";

/**
 * Someone sets the channel's `turn.engine`, as `setConfiguration` stores it.
 * `null` removes it, so the install's engine applies.
 */
export async function setChannelEngine(
  app: Pick<AppContext, "sql" | "state">,
  channelId: string,
  value: string | null,
): Promise<void> {
  const channel = getLocationConfigurationService(app, {
    platform: "slack",
    teamId: SLACK_TEAM_ID,
    channelId,
  });
  if (value === null) await channel.unset(TURN_ENGINE_KEY);
  else await channel.set({ key: TURN_ENGINE_KEY, value });
}

/** A member sets the Space's `turn.engine`, as `setConfiguration` stores it. */
export async function setSpaceEngine(
  app: Pick<AppContext, "sql">,
  spaceId: string,
  value: string,
): Promise<void> {
  const values = { value: JSON.stringify(value), updatedAt: new Date() };
  await app.sql
    .db()
    .insert(juniorSpaceConfigurations)
    .values({ spaceId, key: TURN_ENGINE_KEY, ...values })
    .onConflictDoUpdate({
      target: [
        juniorSpaceConfigurations.spaceId,
        juniorSpaceConfigurations.key,
      ],
      set: values,
    });
}

/**
 * The engine of each Turn that started in a Conversation, oldest first.
 * Only core's Turns have a `junior_turns` row.
 */
export async function turnEngines(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<Engine[]> {
  const db = app.sql.db();
  const started = await db
    .select({ payload: juniorConversationEvents.payload })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "turn_started"),
      ),
    )
    .orderBy(asc(juniorConversationEvents.seq));
  const core = new Set(
    (
      await db
        .select({ id: juniorTurns.id })
        .from(juniorTurns)
        .where(eq(juniorTurns.conversationId, conversationId))
    ).map(({ id }) => id),
  );
  return started.map(({ payload }) =>
    core.has(String(payload["turnId"])) ? "core" : "main",
  );
}

/** A Slack `app_mention` in `channelId`, for a fixture's `slackEvent`. */
export function mentionIn(channelId: string, text: string, ts: string) {
  return {
    type: "app_mention",
    user: TEST_USER_ID,
    channel: channelId,
    text: `<@${TEST_BOT_USER_ID}> ${text}`,
    ts,
    event_ts: ts,
  };
}
