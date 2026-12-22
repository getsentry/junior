import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import type { ApnsClient } from "@/chat/notifications/apns";
import { deletePushTokensById } from "@/chat/notifications/store";
import { fallbackShortTitle } from "@/chat/services/short-title";
import { notificationPreview } from "@/chat/notifications/preview";
import type { PushOutcome } from "@/chat/notifications/push";
import { logInfo } from "@/chat/logging";
import {
  threadStatusColumn,
  type StoredThreadStatus,
} from "@/threads/sql/stored-status";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import { threadWorkOpen } from "@/threads/sql/status";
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
  return (
    row && {
      status: row.status,
      threadId,
      title: row.title?.trim() || undefined,
    }
  );
}

async function readShownTitle(
  app: Pick<AppContext, "sql">,
  thread: { threadId: string; title: string | undefined },
): Promise<string | undefined> {
  if (thread.title) return thread.title;
  const [automationTitles, firstTexts] = await Promise.all([
    readAutomationTitlesByThreadId(app, [thread]),
    readFirstHumanMessageTexts(app.sql.db(), [thread]),
  ]);
  return (
    automationTitles.get(thread.threadId) ??
    (fallbackShortTitle(firstTexts.get(thread.threadId) ?? "", "") || undefined)
  );
}

async function contentState(
  app: Pick<AppContext, "sql">,
  thread: {
    status: StoredThreadStatus;
    threadId: string;
    title: string | undefined;
  },
  reasoning?: TurnReasoning,
) {
  const title = await readShownTitle(app, thread);
  const preview = reasoning && notificationPreview(reasoning.text);
  return {
    status: thread.status,
    ...(title ? { title } : undefined),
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
    "content-state": await contentState(app, thread),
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
): Promise<boolean> {
  const { apns } = app;
  if (!apns) return false;
  const db = app.sql.db();
  const [activities, thread] = await Promise.all([
    listLiveActivities(db, threadId, options.userId),
    readThread(db, threadId),
  ]);
  if (!thread) return false;
  const working = !options.end && thread.status === "working";
  const waiting = !options.end && thread.status === "needs_input";
  const event = working || waiting ? "update" : "end";
  if (!working) {
    const userIds = options.userId
      ? [options.userId]
      : await listTrackingUserIds(db, threadId);
    await mapBounded(userIds, (userId) =>
      app.state.delete(startKey(userId, threadId)),
    );
  }
  if (activities.length === 0) return false;
  const reasoning = working
    ? await readTurnReasoning(app, threadId)
    : undefined;
  const outcomes = await send(apns, activities, {
    event,
    "content-state": await contentState(app, thread, reasoning),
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
  return working && outcomes.some((outcome) => outcome !== "gone");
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
  if (thread?.status === "needs_input") {
    return (await threadWorkOpen(db, threadId)) ? { pushedSeq } : undefined;
  }
  if (thread?.status !== "working") return undefined;
  const reasoning = await readTurnReasoning(app, threadId);
  if (!reasoning || reasoning.seq === pushedSeq) return { pushedSeq };
  const outcomes = await send(
    apns,
    activities,
    {
      event: "update",
      "content-state": await contentState(app, thread, reasoning),
    },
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
