import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import type { JuniorDatabase } from "@/db/db";
import { findUserByEmail } from "@/chat/identities/viewer";
import { readPersonCodeOverview } from "@/chat/code/overview";
import type { CodePersonReport } from "@/chat/code/schema";

export async function readPeopleCode(
  app: Pick<BaseContext, "sql" | "state"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  email: string,
  cursor: string | undefined,
  viewer: User | undefined,
): Promise<CodePersonReport> {
  const subject = await findUserByEmail(app, email);
  if (!subject) {
    const now = new Date();
    return {
      activityDays: [],
      changes: [],
      generatedAt: now.toISOString(),
      summary: {
        closed: 0,
        created: 0,
        idle: 0,
        merged: 0,
        open: 0,
      },
      windowEnd: now.toISOString(),
      windowStart: new Date(
        now.getTime() - 30 * 24 * 60 * 60 * 1_000,
      ).toISOString(),
    };
  }
  return await readPersonCodeOverview(app, db, {
    cursor,
    userId: subject.id,
    viewer,
  });
}
