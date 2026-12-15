import type { AppContext } from "@/app/context-types";
import { eq } from "drizzle-orm";
import { juniorUsers } from "@/db/schema";
import { AUTO_ARCHIVE_DEFAULT_GRACE_HOURS } from "@/db/schema/users";

export type UserSettings = {
  autoArchiveDefault: boolean;
  autoArchiveGraceHours: number;
};

export const DEFAULT_USER_SETTINGS: UserSettings = {
  autoArchiveDefault: false,
  autoArchiveGraceHours: AUTO_ARCHIVE_DEFAULT_GRACE_HOURS,
};

const userSettingsColumns = {
  autoArchiveDefault: juniorUsers.autoArchiveDefault,
  autoArchiveGraceHours: juniorUsers.autoArchiveGraceHours,
};

export async function readUserSettings(
  app: Pick<AppContext, "sql">,
  userId: string,
): Promise<UserSettings | undefined> {
  const [user] = await app.sql
    .db()
    .select(userSettingsColumns)
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  return user;
}

export async function updateUserSettings(
  app: Pick<AppContext, "sql">,
  userId: string,
  settings: Partial<UserSettings>,
): Promise<UserSettings | undefined> {
  const [user] = await app.sql
    .db()
    .update(juniorUsers)
    .set({ ...settings, updatedAt: new Date() })
    .where(eq(juniorUsers.id, userId))
    .returning(userSettingsColumns);
  return user;
}
