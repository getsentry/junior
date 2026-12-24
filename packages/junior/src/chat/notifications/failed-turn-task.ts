import type { PluginTaskContext } from "@sentry/junior-plugin-api";
import { and, asc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ThreadsContext } from "@/threads/context";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { logInfo, setSpanAttributes } from "@/chat/logging";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorIdentities,
  juniorThreadReadPositions,
  juniorTurnInbox,
} from "@/db/schema";
import { findFailureNoticeSeq } from "@/delivery/turn-notices";
import { turnTerminalKey } from "@/threads/turn-lifecycle";
import { readNotificationPause } from "./pause";
import { readPushConfig, sendPushNotificationToUser } from "./push";
import { readThreadTitle } from "./thread-title";

const FAILED_TURN_BODY = "I couldn't finish this request.";

async function webStarterUserId(
  db: JuniorDatabase,
  turnId: string,
): Promise<string | undefined> {
  const [starter] = await db
    .select({ userId: juniorIdentities.userId })
    .from(juniorTurnInbox)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorTurnInbox.actorIdentityId),
    )
    .where(
      and(
        eq(juniorTurnInbox.turnId, turnId),
        eq(sql`${juniorTurnInbox.source}->>'kind'`, "web"),
        isNotNull(juniorIdentities.userId),
      ),
    )
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt))
    .limit(1);
  return starter?.userId ?? undefined;
}

async function hasReadTo(
  db: JuniorDatabase,
  args: { seq: number; threadId: string; userId: string },
): Promise<boolean> {
  const [position] = await db
    .select({ seq: juniorThreadReadPositions.lastReadSeq })
    .from(juniorThreadReadPositions)
    .where(
      and(
        eq(juniorThreadReadPositions.threadId, args.threadId),
        eq(juniorThreadReadPositions.userId, args.userId),
        gte(juniorThreadReadPositions.lastReadSeq, args.seq),
      ),
    )
    .limit(1);
  return position !== undefined;
}

function skip(
  reason: "no_dashboard" | "outside_hours" | "read" | "slack_paused",
) {
  setSpanAttributes({
    "app.notification.outcome": "skipped",
    "app.notification.skip_reason": reason,
  });
  logInfo("notification.failed_turn.skipped", {
    "app.notification.skip_reason": reason,
  });
}

export async function notifyFailedTurn(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    SlackWorkspaceContext &
    Pick<ThreadsContext, "stores">,
  context: Pick<PluginTaskContext, "threadId" | "turnId">,
): Promise<void> {
  const config = readPushConfig(app);
  if (!config) return;
  const { threadId, turnId } = context;
  const end = await app.stores.events.loadByIdempotencyKey(
    threadId,
    turnTerminalKey(turnId),
  );
  if (end?.data.type !== "turn_failed") return;
  const db = app.sql.db();
  const userId = await webStarterUserId(db, turnId);
  if (!userId) return;

  const shownSeq =
    (await findFailureNoticeSeq({ executor: app.sql }, { threadId, turnId })) ??
    end.seq;
  if (await hasReadTo(db, { seq: shownSeq, threadId, userId })) {
    return skip("read");
  }
  const url = getDashboardThreadLink(app, threadId);
  if (!url) return skip("no_dashboard");
  const pause = await readNotificationPause(app, db, userId, Date.now());
  if (pause) return skip(pause);

  await sendPushNotificationToUser({
    config,
    db,
    kind: "failed_turn",
    payload: {
      body: FAILED_TURN_BODY,
      tag: `failed-turn:${turnId}`,
      title: (await readThreadTitle(db, threadId)) ?? app.config.bot.name,
      url,
    },
    userId,
  });
}
