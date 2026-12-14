import { and, asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import {
  juniorThreadEvents,
  juniorSpaceConfigurations,
  juniorTurns,
} from "@/db/schema";
import type { Engine } from "./engine";
import { TEST_BOT_USER_ID, TEST_USER_ID } from "./slack/factories/ids";

const SLACK_TEAM_ID = "T123";
const TURN_ENGINE_KEY = "turn.engine";

export const OTHER_CHANNEL_ID = "C0OTHER";

export const otherEngine = (engine: Engine): Engine =>
  engine === "core" ? "main" : "core";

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

export async function turnEngines(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<Engine[]> {
  const db = app.sql.db();
  const started = await db
    .select({ payload: juniorThreadEvents.payload })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "turn_started"),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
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
