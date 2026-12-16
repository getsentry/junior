import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { isWithinNotificationSchedule } from "./schedule";
import { isPausedBySlack } from "./slack";
import { readNotificationSchedule } from "./store";
import { resolveNotificationTimezone } from "./timezone";

export type NotificationPause = "outside_hours" | "slack_paused";

export async function readNotificationPause(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  db: JuniorDatabase,
  userId: string,
  nowMs: number,
): Promise<NotificationPause | undefined> {
  const schedule = await readNotificationSchedule(db, userId);
  const pausedBySlack =
    schedule.followSlack !== false
      ? await isPausedBySlack(app, db, userId, nowMs)
      : undefined;
  if (pausedBySlack) return "slack_paused";
  if (pausedBySlack !== undefined) return undefined;
  const { timezone } = await resolveNotificationTimezone(app, {
    db,
    nowMs,
    schedule,
    userId,
  });
  return isWithinNotificationSchedule(schedule, timezone, nowMs)
    ? undefined
    : "outside_hours";
}
