import { and, eq, gte, inArray } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import {
  juniorDirectoryGroupMembers,
  juniorDirectoryGroups,
} from "@/db/schema/directory-groups";

const DIRECTORY_GROUP_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const DIRECTORY_GROUP_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MEMBER_INSERT_BATCH = 1000;

type DirectoryGroupMembership = "member" | "not_member" | "no_fresh_sync";

export async function replaceDirectoryGroupMembers(
  sql: JuniorSqlDatabase,
  input: {
    group: string;
    memberEmails: readonly string[];
    nowMs: number;
    syncedBy: string;
  },
): Promise<void> {
  const memberEmails = [...new Set(input.memberEmails)];
  await sql.transaction(async () => {
    const db = sql.db();
    const syncedAt = new Date(input.nowMs);
    await db
      .insert(juniorDirectoryGroups)
      .values({ groupEmail: input.group, syncedAt, syncedBy: input.syncedBy })
      .onConflictDoUpdate({
        target: juniorDirectoryGroups.groupEmail,
        set: { syncedAt, syncedBy: input.syncedBy },
      });
    await db
      .delete(juniorDirectoryGroupMembers)
      .where(eq(juniorDirectoryGroupMembers.groupEmail, input.group));
    for (let i = 0; i < memberEmails.length; i += MEMBER_INSERT_BATCH) {
      // oxlint-disable-next-line no-await-in-loop -- Batches share one transaction and must run in order.
      await db.insert(juniorDirectoryGroupMembers).values(
        memberEmails.slice(i, i + MEMBER_INSERT_BATCH).map((memberEmail) => ({
          groupEmail: input.group,
          memberEmail,
        })),
      );
    }
  });
}

export async function listDueDirectoryGroups(
  db: JuniorDatabase,
  groups: readonly string[],
  nowMs: number,
): Promise<string[]> {
  if (groups.length === 0) return [];
  const fresh = await db
    .select({ group: juniorDirectoryGroups.groupEmail })
    .from(juniorDirectoryGroups)
    .where(
      and(
        inArray(juniorDirectoryGroups.groupEmail, [...groups]),
        gte(
          juniorDirectoryGroups.syncedAt,
          new Date(nowMs - DIRECTORY_GROUP_SYNC_INTERVAL_MS),
        ),
      ),
    );
  const freshGroups = new Set(fresh.map((row) => row.group));
  return groups.filter((group) => !freshGroups.has(group));
}

export async function findDirectoryGroupMembership(
  db: JuniorDatabase,
  input: { email: string; groups: readonly string[]; nowMs: number },
): Promise<DirectoryGroupMembership> {
  const cutoff = new Date(input.nowMs - DIRECTORY_GROUP_MAX_AGE_MS);
  const groups = [...input.groups];
  const [member] = await db
    .select({ group: juniorDirectoryGroupMembers.groupEmail })
    .from(juniorDirectoryGroupMembers)
    .innerJoin(
      juniorDirectoryGroups,
      eq(
        juniorDirectoryGroups.groupEmail,
        juniorDirectoryGroupMembers.groupEmail,
      ),
    )
    .where(
      and(
        eq(juniorDirectoryGroupMembers.memberEmail, input.email),
        inArray(juniorDirectoryGroupMembers.groupEmail, groups),
        gte(juniorDirectoryGroups.syncedAt, cutoff),
      ),
    )
    .limit(1);
  if (member) return "member";
  const [freshGroup] = await db
    .select({ group: juniorDirectoryGroups.groupEmail })
    .from(juniorDirectoryGroups)
    .where(
      and(
        inArray(juniorDirectoryGroups.groupEmail, groups),
        gte(juniorDirectoryGroups.syncedAt, cutoff),
      ),
    )
    .limit(1);
  return freshGroup ? "not_member" : "no_fresh_sync";
}
