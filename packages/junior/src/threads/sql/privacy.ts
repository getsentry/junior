import { and, eq, isNull, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { ThreadPrivacy } from "@/records/thread-values";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads, juniorDestinations } from "@/db/schema";
import { nextDetailVersion } from "@/db/thread-detail-version";

const privacyRoot = alias(juniorThreads, "privacy_root");

export interface RootThreadVisibility {
  rootThreadId: string;
  visibility: ThreadPrivacy | null;
}

interface PrivacyRoot {
  destinationId: string | null;
  rootThreadId: string;
}

async function readRoot(
  executor: Pick<JuniorSqlDatabase, "db">,
  threadId: string,
): Promise<PrivacyRoot | undefined> {
  const rows = await executor
    .db()
    .select({
      requestedThreadId: juniorThreads.threadId,
      requestedParentThreadId: juniorThreads.parentThreadId,
      requestedRootThreadId: juniorThreads.rootThreadId,
      rootThreadId: privacyRoot.threadId,
      rootDestinationId: privacyRoot.destinationId,
      rootParentThreadId: privacyRoot.parentThreadId,
      rootRootThreadId: privacyRoot.rootThreadId,
    })
    .from(juniorThreads)
    .leftJoin(privacyRoot, eq(privacyRoot.threadId, juniorThreads.rootThreadId))
    .where(eq(juniorThreads.threadId, threadId));
  const row = rows[0];
  return row !== undefined &&
    row.requestedRootThreadId !== null &&
    (row.requestedParentThreadId !== null ||
      row.requestedRootThreadId === row.requestedThreadId) &&
    row.rootThreadId === row.requestedRootThreadId &&
    row.rootRootThreadId === row.rootThreadId &&
    row.rootParentThreadId === null
    ? {
        destinationId: row.rootDestinationId,
        rootThreadId: row.rootThreadId,
      }
    : undefined;
}

export async function resolveRootVisibility(
  executor: Pick<JuniorSqlDatabase, "db">,
  threadId: string,
): Promise<RootThreadVisibility> {
  const root = await readRoot(executor, threadId);
  if (!root) {
    return { rootThreadId: threadId, visibility: null };
  }
  await lockRootDestination(executor, root.destinationId, "share");
  const [locked] = await executor
    .db()
    .select({ visibility: juniorThreads.visibility })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, root.rootThreadId));
  return {
    rootThreadId: root.rootThreadId,
    visibility: locked?.visibility ?? null,
  };
}

export function isPublicThread(table: { visibility: AnyPgColumn }): SQL {
  return eq(table.visibility, "public");
}

export async function fillMissingTreeVisibility(
  executor: Pick<JuniorSqlDatabase, "db">,
  rootThreadId: string,
  visibility: ThreadPrivacy,
): Promise<void> {
  const db = executor.db();
  const [root] = await db
    .select({ destinationId: juniorThreads.destinationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, rootThreadId));
  await lockRootDestination(executor, root?.destinationId ?? null, "update");
  await db
    .update(juniorThreads)
    .set({ visibility, detailVersion: nextDetailVersion })
    .where(
      and(
        eq(juniorThreads.rootThreadId, rootThreadId),
        isNull(juniorThreads.visibility),
      ),
    );
}

async function lockRootDestination(
  executor: Pick<JuniorSqlDatabase, "db">,
  destinationId: string | null,
  strength: "share" | "update",
): Promise<void> {
  if (!destinationId) return;
  await executor
    .db()
    .select({ id: juniorDestinations.id })
    .from(juniorDestinations)
    .where(eq(juniorDestinations.id, destinationId))
    .for(strength);
}
