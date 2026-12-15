import type { JuniorDatabase } from "@/db/db";
import { linkedSlackUser } from "@/chat/identities/sql";
import { defaultTimezone, findUserTimezone } from "@/chat/identities/timezone";
import { isValidTimeZone } from "@/automations/schedules/cadence";
import type { NotificationSchedule } from "./schedule";
import type { AppContext } from "@/app/context-types";

export type NotificationTimezoneSource =
  | "manual"
  | "slack"
  | "saved"
  | "default";

export async function resolveNotificationTimezone(
  app: Pick<AppContext, "config" | "slackUsers">,
  args: {
    db: JuniorDatabase;
    nowMs: number;
    schedule: NotificationSchedule;
    userId: string;
  },
): Promise<{ source: NotificationTimezoneSource; timezone: string }> {
  if (args.schedule.timezone && isValidTimeZone(args.schedule.timezone)) {
    return { source: "manual", timezone: args.schedule.timezone };
  }
  const found = await findUserTimezone(app, {
    db: args.db,
    nowMs: args.nowMs,
    slack: await linkedSlackUser(args.db, args.userId),
    userId: args.userId,
  });
  return found ?? { source: "default", timezone: defaultTimezone(app) };
}
