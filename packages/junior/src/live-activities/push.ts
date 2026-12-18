import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import {
  readApnsConfig,
  withApnsSender,
  type ApnsConfig,
} from "@/chat/notifications/apns";
import { deletePushTokensById } from "@/chat/notifications/store";
import type { PushOutcome } from "@/chat/notifications/push";
import { logInfo } from "@/chat/logging";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import {
  listLiveActivities,
  listStartTokens,
  listTrackingUserIds,
  type StoredLiveActivity,
} from "./store";

type PushApp = Pick<AppContext, "config" | "sql" | "state">;

const START_TTL_MS = 30 * 60 * 1000;

function startKey(userId: string, threadId: string): string {
  return `live-activity-start:${userId}:${threadId}`;
}

async function readThread(db: JuniorDatabase, threadId: string) {
  const [row] = await db
    .select({
      status: threadStatusColumn(juniorThreads),
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row && { status: row.status, title: row.title?.trim() || undefined };
}

async function send(
  config: ApnsConfig,
  tokens: readonly StoredLiveActivity[],
  aps: Record<string, unknown>,
): Promise<PushOutcome[]> {
  const timestamp = Math.floor(Date.now() / 1000);
  return await withApnsSender(config, (sendRequest) =>
    mapBounded(tokens, (token) =>
      sendRequest({
        body: JSON.stringify({
          aps: {
            timestamp,
            ...aps,
            ...(aps["event"] === "end"
              ? undefined
              : { "stale-date": timestamp + token.staleMinutes * 60 }),
          },
        }),
        deviceToken: token.token,
        environment: token.environment,
        pushType: "liveactivity",
        topic: `${token.bundleId}.push-type.liveactivity`,
      }),
    ),
  );
}

function outcomeAttributes(outcomes: readonly PushOutcome[]) {
  return {
    "app.notification.devices": outcomes.length,
    "app.notification.delivered": outcomes.filter(
      (outcome) => outcome === "delivered",
    ).length,
  };
}

export async function startLiveActivities(
  app: PushApp,
  threadId: string,
): Promise<void> {
  const config = readApnsConfig(app);
  if (!config) return;
  const db = app.sql.db();
  const [userIds, running, thread] = await Promise.all([
    listTrackingUserIds(db, threadId),
    listLiveActivities(db, threadId),
    readThread(db, threadId),
  ]);
  if (thread?.status !== "working") return;
  const shown = new Set(running.map((activity) => activity.userId));
  const claimed = await mapBounded(
    userIds.filter((userId) => !shown.has(userId)),
    async (userId) =>
      (await app.state.setIfNotExists(
        startKey(userId, threadId),
        true,
        START_TTL_MS,
      ))
        ? [userId]
        : [],
  );
  const tokens = await listStartTokens(db, claimed.flat());
  if (tokens.length === 0) return;
  const outcomes = await send(config, tokens, {
    event: "start",
    "input-push-token": 1,
    "attributes-type": "ThreadActivityAttributes",
    attributes: { threadId },
    "content-state": {
      status: "working",
      ...(thread.title ? { title: thread.title } : undefined),
    },
    alert: { title: "Working", body: thread.title ?? "A new thread" },
  });
  await deletePushTokensById(
    db,
    tokens
      .filter((_, index) => outcomes[index] === "gone")
      .map((token) => token.id),
  );
  logInfo("notification.live_activity.started", outcomeAttributes(outcomes));
}

export async function pushLiveActivityState(
  app: PushApp,
  threadId: string,
  options: { end?: boolean; userId?: string } = {},
): Promise<void> {
  const config = readApnsConfig(app);
  if (!config) return;
  const db = app.sql.db();
  const [activities, thread] = await Promise.all([
    listLiveActivities(db, threadId, options.userId),
    readThread(db, threadId),
  ]);
  if (!thread) return;
  const event = !options.end && thread.status === "working" ? "update" : "end";
  if (event === "end") {
    const userIds = options.userId
      ? [options.userId]
      : await listTrackingUserIds(db, threadId);
    await mapBounded(userIds, (userId) =>
      app.state.delete(startKey(userId, threadId)),
    );
  }
  if (activities.length === 0) return;
  const outcomes = await send(config, activities, {
    event,
    "content-state": {
      status: thread.status,
      ...(thread.title ? { title: thread.title } : undefined),
    },
    ...(options.end
      ? { "dismissal-date": Math.floor(Date.now() / 1000) - 1 }
      : undefined),
  });
  await deletePushTokensById(
    db,
    activities
      .filter((_, index) => event === "end" || outcomes[index] === "gone")
      .map((activity) => activity.id),
  );
  logInfo(
    event === "end"
      ? "notification.live_activity.ended"
      : "notification.live_activity.updated",
    outcomeAttributes(outcomes),
  );
}
