import type {
  PluginRegistration,
  PluginTaskContext,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import { readApnsConfig, withApnsSender } from "@/chat/notifications/apns";
import { deletePushTokensById } from "@/chat/notifications/store";
import { logInfo } from "@/chat/logging";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import { listLiveActivities } from "./store";

export const LIVE_ACTIVITIES_REGISTRATION_NAME = "live-activities";

async function readThread(db: JuniorDatabase, threadId: string) {
  const [row] = await db
    .select({
      status: threadStatusColumn(juniorThreads),
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row;
}

async function updateLiveActivities(
  app: Pick<AppContext, "config" | "sql">,
  context: PluginTaskContext,
): Promise<void> {
  const config = readApnsConfig(app);
  if (!config) return;
  const db = app.sql.db();
  const { threadId } = await context.run.load();
  const activities = await listLiveActivities(db, threadId);
  if (activities.length === 0) return;
  const thread = await readThread(db, threadId);
  if (!thread) return;
  const event = thread.status === "working" ? "update" : "end";
  const title = thread.title?.trim();
  const body = JSON.stringify({
    aps: {
      timestamp: Math.floor(Date.now() / 1000),
      event,
      "content-state": {
        status: thread.status,
        ...(title ? { title } : undefined),
      },
    },
  });
  const outcomes = await withApnsSender(config, (send) =>
    mapBounded(activities, (activity) =>
      send({
        body,
        deviceToken: activity.token,
        environment: activity.environment,
        pushType: "liveactivity",
        topic: `${activity.bundleId}.push-type.liveactivity`,
      }),
    ),
  );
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
    {
      "app.notification.devices": outcomes.length,
      "app.notification.delivered": outcomes.filter(
        (outcome) => outcome === "delivered",
      ).length,
    },
  );
}

export function liveActivitiesRegistration(
  app: Pick<AppContext, "config" | "sql">,
): PluginRegistration {
  return {
    manifest: {
      name: LIVE_ACTIVITIES_REGISTRATION_NAME,
      displayName: "Live Activities",
      description: "Thread status on Apple Live Activities",
    },
    tasks: {
      updateLiveActivities: {
        async run(context) {
          await updateLiveActivities(app, context);
        },
      },
    },
  };
}
