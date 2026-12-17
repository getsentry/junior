/*
 * TODO(dcramer): Delete with its callers after that input and those
 * authorizations expire and no `dashboard:` credential keys remain.
 */
import type { AppContext } from "@/app/context-types";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { User } from "@sentry/junior-plugin-api";
import { juniorUsers } from "@/db/schema";

const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function legacyWebActorUserId(email: string): string {
  const hash = createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex");
  return `dashboard:${hash.slice(0, 24)}`;
}

export function webActorUserIds(
  user: Pick<User, "email" | "id">,
): [string, string] {
  return [user.id, legacyWebActorUserId(user.email)];
}

export async function findLegacyWebActorUserId(
  app: Pick<AppContext, "sql">,
  userId: string,
): Promise<string | undefined> {
  if (!USER_ID_PATTERN.test(userId)) return undefined;
  const rows = await app.sql
    .db()
    .select({ email: juniorUsers.primaryEmailNormalized })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  return rows[0] ? legacyWebActorUserId(rows[0].email) : undefined;
}
