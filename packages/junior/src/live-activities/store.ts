import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorLiveActivities } from "@/db/schema";
import type { ApnsEnvironment } from "@/chat/notifications/store";

export interface LiveActivityInput {
  bundleId: string;
  environment: ApnsEnvironment;
  token: string;
}

export interface StoredLiveActivity extends LiveActivityInput {
  id: string;
}

export async function saveLiveActivity(
  db: JuniorDatabase,
  args: LiveActivityInput & { nowMs: number; threadId: string; userId: string },
): Promise<void> {
  await db
    .insert(juniorLiveActivities)
    .values({
      id: randomUUID(),
      userId: args.userId,
      threadId: args.threadId,
      token: args.token,
      bundleId: args.bundleId,
      environment: args.environment,
      createdAt: new Date(args.nowMs),
    })
    .onConflictDoUpdate({
      target: juniorLiveActivities.token,
      set: {
        userId: args.userId,
        threadId: args.threadId,
        bundleId: args.bundleId,
        environment: args.environment,
      },
    });
}

export async function listLiveActivities(
  db: JuniorDatabase,
  threadId: string,
): Promise<StoredLiveActivity[]> {
  return await db
    .select({
      bundleId: juniorLiveActivities.bundleId,
      environment: juniorLiveActivities.environment,
      id: juniorLiveActivities.id,
      token: juniorLiveActivities.token,
    })
    .from(juniorLiveActivities)
    .where(eq(juniorLiveActivities.threadId, threadId));
}

export async function deleteLiveActivities(
  db: JuniorDatabase,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .delete(juniorLiveActivities)
    .where(inArray(juniorLiveActivities.id, [...ids]));
}
