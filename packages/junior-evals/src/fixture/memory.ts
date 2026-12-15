import type { AppContext } from "@/app/context";
import {
  createMemoryStore,
  type MemoryDb,
  type MemoryRecord,
} from "@/chat/memory/store";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { DEFAULT_SLACK_AUTHOR, SLACK_TEAM_ID } from "./slack";

const LIST_LIMIT = 200;

export async function readMemories(app: AppContext): Promise<MemoryRecord[]> {
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions
  const db = app.sql.db() as unknown as MemoryDb;
  const store = createMemoryStore(db, {
    actor: {
      platform: "slack",
      teamId: SLACK_TEAM_ID,
      userId: DEFAULT_SLACK_AUTHOR.userId,
    },
    source: createSlackSource({
      channelId: `D${DEFAULT_SLACK_AUTHOR.userId}`,
      teamId: SLACK_TEAM_ID,
      visibility: "private",
    }),
  });
  return await store.listMemories({ limit: LIST_LIMIT });
}
