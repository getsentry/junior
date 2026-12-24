import type { NotificationsContext } from "@/chat/notifications/context";
import type { ThreadsContext } from "@/threads/context";
import { QUESTION_SUBJECT_KIND } from "@/questions/request";
import { eq } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import type { ApnsClient } from "@/chat/notifications/apns";
import { deletePushTokensById } from "@/chat/notifications/store";
import { fallbackShortTitle } from "@/threads/short-title";
import { notificationPreview } from "@/chat/notifications/preview";
import type { PushOutcome } from "@/chat/notifications/push";
import { logInfo, runBestEffort } from "@/chat/logging";
import { ownerThreadId, type InboxItem } from "@/inbox-items/store";
import { hasOpenQuestion } from "@/inbox-items/waiting";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import type { StoredThreadStatus } from "@/records/thread-values";
import { readAutomationTitlesByThreadId } from "@/threads/automation-titles";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import { threadWorkOpen } from "@/threads/sql/status";
import {
  readTurnReasoning,
  type TurnReasoning,
} from "@/chat/notifications/live-activities/reasoning";
import {
  listLiveActivities,
  listStartTokens,
  listTrackingUserIds,
  type StoredLiveActivity,
} from "@/chat/notifications/live-activities/store";

export type PushApp = NotificationsContext &
  Pick<BaseContext, "sql" | "state"> &
  Pick<ThreadsContext, "stores">;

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
  app: Pick<BaseContext, "sql">,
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
  app: Pick<BaseContext, "sql">,
  thread: {
    status: StoredThreadStatus;
    threadId: string;
    title: string | undefined;
  },
  reasoning?: TurnReasoning,
): Promise<{ reasoning?: string; status: StoredThreadStatus; title?: string }> {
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
  const asked =
    options.end || working || thread.status === "stopped"
      ? new Set<string>()
      : await listAskedUserIds(db, threadId, activities);
  const state = await contentState(app, thread, reasoning);
  const waiting = activities.filter(({ userId }) => asked.has(userId));
  const others = activities.filter(({ userId }) => !asked.has(userId));
  const live = working || (!options.end && thread.status === "needs_input");
  await pushState(app, apns, waiting, {
    event: "update",
    "content-state": { ...state, status: "needs_input", waitingOnYou: true },
  });
  const updated = await pushState(app, apns, others, {
    event: live ? "update" : "end",
    "content-state": state,
    ...(options.end
      ? { "dismissal-date": Math.floor(Date.now() / 1000) - 1 }
      : undefined),
  });
  return working && updated;
}

async function listAskedUserIds(
  db: JuniorDatabase,
  threadId: string,
  activities: readonly StoredLiveActivity[],
): Promise<Set<string>> {
  const userIds = [...new Set(activities.map(({ userId }) => userId))];
  const asked = await mapBounded(userIds, async (userId) =>
    (await hasOpenQuestion(db, threadId, userId)) ? [userId] : [],
  );
  return new Set(asked.flat());
}

async function pushState(
  app: Pick<BaseContext, "sql">,
  apns: ApnsClient,
  activities: readonly StoredLiveActivity[],
  aps: { event: "end" | "update" } & Record<string, unknown>,
): Promise<boolean> {
  if (activities.length === 0) return false;
  const outcomes = await send(apns, activities, aps);
  const ended = aps.event === "end";
  await deletePushTokensById(
    app.sql.db(),
    activities
      .filter((_, index) => ended || outcomes[index] === "gone")
      .map((activity) => activity.id),
  );
  logInfo(
    ended
      ? "notification.live_activity.ended"
      : "notification.live_activity.updated",
    outcomeAttributes(outcomes),
  );
  return outcomes.some((outcome) => outcome !== "gone");
}

export async function endDismissedQuestionLiveActivities(
  app: PushApp,
  item: InboxItem,
): Promise<void> {
  const threadId = ownerThreadId(item);
  if (
    !app.apns ||
    !threadId ||
    item.status !== "dismissed" ||
    item.subject.kind !== QUESTION_SUBJECT_KIND
  ) {
    return;
  }
  await runBestEffort(async () => {
    const db = app.sql.db();
    const [workOpen, questionOpen] = await Promise.all([
      threadWorkOpen(db, threadId),
      hasOpenQuestion(db, threadId),
    ]);
    if (workOpen) return;
    await pushLiveActivityState(app, threadId, { end: !questionOpen });
  }, "notification.live_activity.failed");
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
