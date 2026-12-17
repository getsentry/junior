import { and, eq } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorPushTokens } from "@/db/schema";
import type { ApnsEnvironment } from "@/chat/notifications/store";

export interface StoredLiveActivity {
  bundleId: string;
  environment: ApnsEnvironment;
  id: string;
  token: string;
}

export async function listLiveActivities(
  db: JuniorDatabase,
  threadId: string,
): Promise<StoredLiveActivity[]> {
  const rows = await db
    .select({
      bundleId: juniorPushTokens.bundleId,
      environment: juniorPushTokens.environment,
      id: juniorPushTokens.id,
      token: juniorPushTokens.address,
    })
    .from(juniorPushTokens)
    .where(
      and(
        eq(juniorPushTokens.threadId, threadId),
        eq(juniorPushTokens.kind, "apns_live_activity"),
      ),
    );
  return rows.flatMap(({ bundleId, environment, id, token }) =>
    bundleId && environment ? [{ bundleId, environment, id, token }] : [],
  );
}
