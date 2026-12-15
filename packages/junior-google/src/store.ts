import { and, eq } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { juniorGoogleAccounts } from "./db/schema";

export type GoogleDb = PgAsyncDatabase<PgQueryResultHKT>;

export type GoogleAccountRecord = typeof juniorGoogleAccounts.$inferSelect;

export async function getGoogleAccount(
  db: GoogleDb,
  accountEmail: string,
): Promise<GoogleAccountRecord | undefined> {
  const [row] = await db
    .select()
    .from(juniorGoogleAccounts)
    .where(eq(juniorGoogleAccounts.accountEmail, accountEmail))
    .limit(1);
  return row;
}

export async function saveGoogleAccount(
  db: GoogleDb,
  record: GoogleAccountRecord,
): Promise<void> {
  await db
    .insert(juniorGoogleAccounts)
    .values(record)
    .onConflictDoUpdate({
      target: juniorGoogleAccounts.accountEmail,
      set: {
        refreshToken: record.refreshToken,
        scope: record.scope,
        connectedBy: record.connectedBy,
        connectedAtMs: record.connectedAtMs,
      },
    });
}

export async function deleteRejectedGoogleAccount(
  db: GoogleDb,
  record: Pick<GoogleAccountRecord, "accountEmail" | "refreshToken">,
): Promise<void> {
  await db
    .delete(juniorGoogleAccounts)
    .where(
      and(
        eq(juniorGoogleAccounts.accountEmail, record.accountEmail),
        eq(juniorGoogleAccounts.refreshToken, record.refreshToken),
      ),
    );
}

export function googleAccountStatus(record: GoogleAccountRecord) {
  return {
    accountEmail: record.accountEmail,
    connectedAt: new Date(record.connectedAtMs).toISOString(),
    connectedBy: record.connectedBy,
    scope: record.scope,
  };
}
