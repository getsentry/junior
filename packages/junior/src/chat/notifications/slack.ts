import type { BaseContext } from "@/base-context";
import type { JuniorDatabase } from "@/db/db";
import { linkedSlackUser } from "@/chat/identities/sql";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import { CACHE_LOAD_TIMEOUT_MS } from "@sentry/junior-plugin-api";
import { createCache } from "@/chat/state/cache";

const SLACK_PAUSE_BUCKET_MS = 60_000;

export async function isPausedBySlack(
  app: Pick<BaseContext, "state"> & SlackWorkspaceContext,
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
        ? await app.slackWorkspace.isDndActive(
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
  app: SlackWorkspaceContext,
  db: JuniorDatabase,
  userId: string,
): Promise<boolean> {
  const slack = await linkedSlackUser(db, userId);
  return slack
    ? ((await app.slackWorkspace.isUserActive(slack.userId)) ?? false)
    : false;
}
