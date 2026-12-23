import type { JuniorDatabase } from "@/db/db";
import type { Actor } from "@/chat/actor";
import {
  linkedSlackUser,
  readUserTimezone,
  saveUserTimezone,
} from "@/chat/identities/sql";
import { isValidTimeZone } from "@/automations/schedules/cadence";
import { lookupSlackUser } from "@/chat/slack/user";
import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";

interface UserTimezone {
  source: "slack" | "saved";
  timezone: string;
}

export function defaultTimezone(app: Pick<BaseContext, "config">): string {
  return app.config.deployment.timezone;
}

export async function findUserTimezone(
  app: Pick<AppContext, "config" | "slackUsers">,
  args: {
    db: JuniorDatabase;
    nowMs: number;
    slack?: { teamId: string; userId: string } | undefined;
    userId?: string | undefined;
  },
): Promise<UserTimezone | undefined> {
  const profile = args.slack
    ? await lookupSlackUser(app, args.slack.teamId, args.slack.userId)
    : undefined;
  const timezone = profile?.timezone;
  if (timezone && isValidTimeZone(timezone)) {
    if (args.userId) {
      await saveUserTimezone(args.db, args.userId, timezone, args.nowMs);
    }
    return { source: "slack", timezone };
  }
  const saved = args.userId
    ? await readUserTimezone(args.db, args.userId)
    : undefined;
  return saved && isValidTimeZone(saved)
    ? { source: "saved", timezone: saved }
    : undefined;
}

export async function resolveUserTimezone(
  app: Pick<AppContext, "config" | "slackUsers">,
  args: {
    db: JuniorDatabase;
    nowMs: number;
    slack?: { teamId: string; userId: string };
    userId?: string;
  },
): Promise<string> {
  return (await findUserTimezone(app, args))?.timezone ?? defaultTimezone(app);
}

export async function findActorTimezone(
  app: Pick<AppContext, "config" | "slackUsers">,
  args: {
    actor: Actor | undefined;
    db: JuniorDatabase;
    nowMs: number;
    resolveUserId: () => Promise<string | undefined>;
  },
): Promise<string | undefined> {
  const { actor } = args;
  if (actor?.platform === "slack") {
    return (
      await findUserTimezone(app, {
        db: args.db,
        nowMs: args.nowMs,
        slack: { teamId: actor.teamId, userId: actor.userId },
        userId: await args.resolveUserId(),
      })
    )?.timezone;
  }
  if (actor?.platform === "web") {
    return (
      await findUserTimezone(app, {
        db: args.db,
        nowMs: args.nowMs,
        slack: await linkedSlackUser(args.db, actor.userId),
        userId: actor.userId,
      })
    )?.timezone;
  }
  return undefined;
}
