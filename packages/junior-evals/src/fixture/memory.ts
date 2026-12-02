import type { AppContext } from "@/app/context";
/**
 * Stored memories for tests that run the agent with Memory.
 *
 * `readMemories()` reads through the Memory store, as
 * `insertMemory()` writes through it. Tests do not read memory tables.
 */
import {
  createMemoryStore,
  type MemoryDb,
  type MemoryRecord,
} from "@/chat/memory/store";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { DEFAULT_SLACK_AUTHOR, SLACK_TEAM_ID } from "./slack";

/** The most memories that the store lists in one call. */
const LIST_LIMIT = 200;

/**
 * Return the active memories that any person can recall, newest first. A
 * memory that Junior forgot or replaced is not in the list.
 */
export async function readMemories(app: AppContext): Promise<MemoryRecord[]> {
  // All memory is public, so the reader's Source does not change the list.
  // Junior and the Memory store type the same Drizzle client with separate
  // schemas.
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
