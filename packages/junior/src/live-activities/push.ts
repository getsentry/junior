import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import type { ApnsClient } from "@/chat/notifications/apns";
import { deletePushTokensById } from "@/chat/notifications/store";
import { notificationPreview } from "@/chat/notifications/preview";
import type { PushOutcome } from "@/chat/notifications/push";
import { logInfo } from "@/chat/logging";
import {
  threadStatusColumn,
  type StoredThreadStatus,
} from "@/threads/sql/stored-status";
import { readTurnReasoning, type TurnReasoning } from "./reasoning";
import {
  listLiveActivities,
  listStartTokens,
  listTrackingUserIds,
  type StoredLiveActivity,
} from "./store";

export type PushApp = Pick<AppContext, "apns" | "sql" | "state" | "stores">;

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

function contentState(
  thread: { status: StoredThreadStatus; title: string | undefined },
  reasoning?: TurnReasoning,
) {
  const preview = reasoning && notificationPreview(reasoning.text);
  return {
    status: thread.status,
    ...(thread.title ? { title: thread.title } : undefined),
    ...(preview ? { reasoning: preview } : undefined),
  };
}

async function send(
  apns: ApnsClient,
  tokens: readonly StoredLiveActivity[],
  aps: Record<string, unknown>,
  priority: 5 | 10 = 10,
): Promise<PushOutcome[]> {
  const timestamp = Math.floor(Date.now() / 1000);
  return await mapBounded(tokens, (token) =>
    apns.send({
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
      priority,
      pushType: "liveactivity",
      topic: `${token.bundleId}.push-type.liveactivity`,
    }),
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
  const { apns } = app;
  if (!apns) return;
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
  const outcomes = await send(apns, tokens, {
    event: "start",
    "input-push-token": 1,
    "attributes-type": "ThreadActivityAttributes",
    attributes: { threadId },
    "content-state": contentState(thread),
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
  const { apns } = app;
  if (!apns) return;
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
  const reasoning =
    event === "update" ? await readTurnReasoning(app, threadId) : undefined;
  const outcomes = await send(apns, activities, {
    event,
    "content-state": contentState(thread, reasoning),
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

export async function pushLiveActivityReasoning(
  app: PushApp,
  threadId: string,
  pushedSeq: number | undefined,
): Promise<{ pushedSeq: number | undefined } | undefined> {
  const { apns } = app;
  if (!apns) return undefined;
  const db = app.sql.db();
  const [activities, thread] = await Promise.all([
    listLiveActivities(db, threadId),
    readThread(db, threadId),
  ]);
  if (activities.length === 0) return undefined;
  if (thread?.status === "needs_input") return { pushedSeq };
  if (thread?.status !== "working") return undefined;
  const reasoning = await readTurnReasoning(app, threadId);
  if (!reasoning || reasoning.seq === pushedSeq) return { pushedSeq };
  const outcomes = await send(
    apns,
    activities,
    { event: "update", "content-state": contentState(thread, reasoning) },
    5,
  );
  await deletePushTokensById(
    db,
    activities
      .filter((_, index) => outcomes[index] === "gone")
      .map((activity) => activity.id),
  );
  logInfo("notification.live_activity.updated", outcomeAttributes(outcomes));
  return { pushedSeq: reasoning.seq };
}
