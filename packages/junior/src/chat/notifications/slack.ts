import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { linkedSlackUser } from "@/chat/identities/sql";
import { isSlackDndActive } from "@/chat/slack/dnd";
import { isSlackUserActive } from "@/chat/slack/presence";
import { CACHE_LOAD_TIMEOUT_MS } from "@sentry/junior-plugin-api";
import { createCache } from "@/chat/state/cache";

const SLACK_PAUSE_BUCKET_MS = 60_000;

export async function isPausedBySlack(
  app: Pick<AppContext, "config" | "state">,
  db: JuniorDatabase,
  userId: string,
  nowMs: number,
): Promise<boolean | undefined> {
  const bucket = Math.floor(nowMs / SLACK_PAUSE_BUCKET_MS);
  const paused = await createCache(app.state, "core").getOrLoad(
    `notifications:slack-paused:${userId}:${bucket}`,
    async () => {
      const slack = await linkedSlackUser(db, userId);
      const value = slack
        ? await isSlackDndActive(
            app,
            slack.userId,
            nowMs,
            AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
          )
        : null;
      return { value: value ?? null, ttlMs: SLACK_PAUSE_BUCKET_MS };
    },
  );
  return paused ?? undefined;
}

export async function isActiveInSlack(
  app: Pick<AppContext, "config">,
  db: JuniorDatabase,
  userId: string,
): Promise<boolean> {
  const slack = await linkedSlackUser(db, userId);
  return slack
    ? ((await isSlackUserActive(app, slack.userId)) ?? false)
    : false;
}
