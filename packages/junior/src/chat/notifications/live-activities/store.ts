import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomationRuns,
  juniorLiveActivityFollows,
  juniorPushTokens,
  juniorThreadParticipants,
  juniorUsers,
} from "@/db/schema";
import type { ApnsEnvironment } from "@/chat/notifications/store";
import { LIVE_ACTIVITY_DEFAULT_STALE_MINUTES } from "@/db/schema/users";
import type {
  LiveActivitySettings,
  LiveActivitySettingsBody,
} from "@/chat/notifications/live-activities/schema";

export interface StoredLiveActivity {
  bundleId: string;
  environment: ApnsEnvironment;
  id: string;
  staleMinutes: number;
  token: string;
  userId: string;
}

export type LiveActivityTarget =
  | { threadId: string }
  | { automationId: string };

async function listApnsTokens(
  db: JuniorDatabase,
  where: ReturnType<typeof and>,
): Promise<StoredLiveActivity[]> {
  const rows = await db
    .select({
      bundleId: juniorPushTokens.bundleId,
      environment: juniorPushTokens.environment,
      id: juniorPushTokens.id,
      staleMinutes: juniorUsers.liveActivityStaleMinutes,
      token: juniorPushTokens.address,
      userId: juniorPushTokens.userId,
    })
    .from(juniorPushTokens)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorPushTokens.userId))
    .where(where);
  return rows.flatMap(({ bundleId, environment, ...row }) =>
    bundleId && environment ? [{ ...row, bundleId, environment }] : [],
  );
}

export async function listLiveActivities(
  db: JuniorDatabase,
  threadId: string,
  userId?: string,
): Promise<StoredLiveActivity[]> {
  return await listApnsTokens(
    db,
    and(
      eq(juniorPushTokens.threadId, threadId),
      eq(juniorPushTokens.kind, "apns_live_activity"),
      userId ? eq(juniorPushTokens.userId, userId) : undefined,
    ),
  );
}

export async function listStartTokens(
  db: JuniorDatabase,
  userIds: readonly string[],
): Promise<StoredLiveActivity[]> {
  if (userIds.length === 0) return [];
  return await listApnsTokens(
    db,
    and(
      inArray(juniorPushTokens.userId, [...userIds]),
      eq(juniorPushTokens.kind, "apns_live_activity_start"),
    ),
  );
}

function targetWhere(userId: string, target: LiveActivityTarget) {
  return and(
    eq(juniorLiveActivityFollows.userId, userId),
    "threadId" in target
      ? eq(juniorLiveActivityFollows.threadId, target.threadId)
      : eq(juniorLiveActivityFollows.automationId, target.automationId),
  );
}

export async function readFollow(
  db: JuniorDatabase,
  userId: string,
  target: LiveActivityTarget,
): Promise<boolean> {
  const rows = await db
    .select({ userId: juniorLiveActivityFollows.userId })
    .from(juniorLiveActivityFollows)
    .where(targetWhere(userId, target))
    .limit(1);
  return rows.length > 0;
}

export async function setFollow(
  db: JuniorDatabase,
  userId: string,
  target: LiveActivityTarget,
  follows: boolean,
  nowMs: number,
): Promise<void> {
  if (!follows) {
    await db
      .delete(juniorLiveActivityFollows)
      .where(targetWhere(userId, target));
    return;
  }
  await db
    .insert(juniorLiveActivityFollows)
    .values({ userId, ...target, createdAt: new Date(nowMs) })
    .onConflictDoNothing();
}

export async function readLiveActivitySettings(
  db: JuniorDatabase,
  userId: string,
): Promise<LiveActivitySettings> {
  const [[row], [token]] = await Promise.all([
    db
      .select({
        pinnedThreads: juniorUsers.liveActivityPinnedThreads,
        staleMinutes: juniorUsers.liveActivityStaleMinutes,
      })
      .from(juniorUsers)
      .where(eq(juniorUsers.id, userId))
      .limit(1),
    db
      .select({ id: juniorPushTokens.id })
      .from(juniorPushTokens)
      .where(
        and(
          eq(juniorPushTokens.userId, userId),
          eq(juniorPushTokens.kind, "apns_live_activity_start"),
        ),
      )
      .limit(1),
  ]);
  return {
    available: token !== undefined,
    pinnedThreads: row?.pinnedThreads ?? false,
    staleMinutes: row?.staleMinutes ?? LIVE_ACTIVITY_DEFAULT_STALE_MINUTES,
  };
}

export async function saveLiveActivitySettings(
  db: JuniorDatabase,
  userId: string,
  settings: LiveActivitySettingsBody,
  nowMs: number,
): Promise<void> {
  await db
    .update(juniorUsers)
    .set({
      ...(settings.pinnedThreads === undefined
        ? undefined
        : { liveActivityPinnedThreads: settings.pinnedThreads }),
      ...(settings.staleMinutes === undefined
        ? undefined
        : { liveActivityStaleMinutes: settings.staleMinutes }),
      updatedAt: new Date(nowMs),
    })
    .where(eq(juniorUsers.id, userId));
}

export async function readPinnedTracking(
  db: JuniorDatabase,
  userId: string,
  threadId: string,
): Promise<boolean> {
  const rows = await db
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorThreadParticipants.userId))
    .where(
      and(
        eq(juniorThreadParticipants.userId, userId),
        eq(juniorThreadParticipants.rootThreadId, threadId),
        isNotNull(juniorThreadParticipants.pinnedAt),
        eq(juniorUsers.liveActivityPinnedThreads, true),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listTrackingUserIds(
  db: JuniorDatabase,
  threadId: string,
): Promise<string[]> {
  const follows = db
    .select({ userId: juniorLiveActivityFollows.userId })
    .from(juniorLiveActivityFollows)
    .where(eq(juniorLiveActivityFollows.threadId, threadId));
  const automations = db
    .select({ userId: juniorLiveActivityFollows.userId })
    .from(juniorLiveActivityFollows)
    .innerJoin(
      juniorAutomationRuns,
      eq(
        juniorAutomationRuns.automationId,
        juniorLiveActivityFollows.automationId,
      ),
    )
    .where(eq(juniorAutomationRuns.threadId, threadId));
  const pinned = db
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorThreadParticipants.userId))
    .where(
      and(
        eq(juniorThreadParticipants.rootThreadId, threadId),
        isNotNull(juniorThreadParticipants.pinnedAt),
        eq(juniorUsers.liveActivityPinnedThreads, true),
      ),
    );
  const rows = await follows.union(automations).union(pinned);
  return rows.map((row) => row.userId);
}
