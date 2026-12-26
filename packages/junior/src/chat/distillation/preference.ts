import { eq, sql } from "drizzle-orm";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { juniorIdentities, juniorThreads, juniorUsers } from "@/db/schema";

const preferencesSchema = z
  .object({ contextDistillation: z.boolean().catch(false) })
  .partial();

export function isDistillationAvailable(
  app: Pick<BaseContext, "config">,
): boolean {
  return isExperimentalFeatureEnabled(app, "context-distillation");
}

export async function readDistillationPreference(
  app: Pick<BaseContext, "sql">,
  userId: string,
): Promise<boolean> {
  const [row] = await app.sql
    .db()
    .select({ preferences: juniorUsers.preferences })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, userId))
    .limit(1);
  return (
    row !== undefined &&
    preferencesSchema.parse(row.preferences).contextDistillation === true
  );
}

export async function saveDistillationPreference(
  app: Pick<BaseContext, "sql">,
  userId: string,
  enabled: boolean,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .update(juniorUsers)
    .set({
      preferences: sql`${juniorUsers.preferences} || ${JSON.stringify({ contextDistillation: enabled })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(juniorUsers.id, userId))
    .returning({ id: juniorUsers.id });
  return rows.length > 0;
}

async function rootThreadId(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<string> {
  const [row] = await app.sql
    .db()
    .select({ rootThreadId: juniorThreads.rootThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row?.rootThreadId ?? threadId;
}

export async function threadOptedIn(
  app: Pick<BaseContext, "config" | "sql">,
  threadId: string,
): Promise<boolean> {
  if (!isDistillationAvailable(app)) {
    return false;
  }
  const [row] = await app.sql
    .db()
    .select({ preferences: juniorUsers.preferences })
    .from(juniorThreads)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreads.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(eq(juniorThreads.threadId, await rootThreadId(app, threadId)))
    .limit(1);
  return (
    row !== undefined &&
    preferencesSchema.parse(row.preferences).contextDistillation === true
  );
}
