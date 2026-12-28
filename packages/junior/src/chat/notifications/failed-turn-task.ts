import type { PluginTaskContext } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ThreadsContext } from "@/threads/context";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { readCachedUserByIdentityId } from "@/chat/identities/user-cache";
import { findTurnActor, findTurnSource } from "@/core/turn/inbox";
import { findFailureNoticeSeq } from "@/delivery/turn-notices";
import { readThreadReadPosition } from "@/threads/read-position";
import { turnTerminalKey } from "@/threads/turn-lifecycle";
import { inputSource } from "@/turn-records/input-source";
import { readNotificationPause } from "./pause";
import { readPushConfig, sendPushNotificationToUser } from "./push";
import { recordSentPush, recordSkippedPush } from "./task-outcome";
import { readThreadTitle } from "./thread-title";

const FAILED_TURN_BODY = "I couldn't finish this request.";

async function webStarterUserId(
  app: Pick<BaseContext, "sql" | "state">,
  turnId: string,
): Promise<string | undefined> {
  const ctx = { executor: app.sql };
  const [source, identityId] = await Promise.all([
    findTurnSource(ctx, turnId),
    findTurnActor(ctx, turnId),
  ]);
  if (!source || !identityId || inputSource(source).kind !== "web") {
    return undefined;
  }
  return (await readCachedUserByIdentityId(app, app.sql.db(), identityId))?.user
    .id;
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
  const userId = await webStarterUserId(app, turnId);
  if (!userId) return;

  const shownSeq =
    (await findFailureNoticeSeq({ executor: app.sql }, { threadId, turnId })) ??
    end.seq;
  const db = app.sql.db();
  const position = await readThreadReadPosition(db, { id: userId }, threadId);
  if (position && position.lastReadSeq >= shownSeq) {
    return recordSkippedPush("failed_turn", "read");
  }
  const url = getDashboardThreadLink(app, threadId);
  if (!url) return recordSkippedPush("failed_turn", "no_dashboard");
  const pause = await readNotificationPause(app, db, userId, Date.now());
  if (pause) return recordSkippedPush("failed_turn", pause);

  const result = await sendPushNotificationToUser({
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
  recordSentPush(result);
}
