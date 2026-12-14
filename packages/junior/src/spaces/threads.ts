import type { AppContext } from "@/app/context-types";
import { and, eq, inArray, isNull, not, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { ownLocalDestination } from "@/threads/destination";
import type { Location } from "@/threads/location";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/threads/sql/destination-upsert";
import { withThreadMutationLock } from "@/threads/sql/store";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import { isSpaceRoot, rootSpaceIdSql } from "@/spaces/tree-space";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";

const spaceParent = alias(juniorThreads, "space_parent");

export interface SpaceRef {
  id: string;
  name: string;
}

export async function readSpaceRefs(
  db: JuniorDatabase,
  spaceIds: Iterable<string>,
): Promise<Map<string, SpaceRef>> {
  const ids = [...new Set(spaceIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: juniorThreads.spaceId,
      name: juniorThreads.title,
    })
    .from(juniorThreads)
    .where(inArray(juniorThreads.spaceId, ids));
  return new Map(
    rows.flatMap(({ id, name }) =>
      id ? [[id, { id, name: name ?? "" }]] : [],
    ),
  );
}

export type SpaceMoveRefusal =
  | "not_found"
  | "moved"
  | "private"
  | "private_space";

export interface SpaceMoveTarget {
  rootConversationId: string;
  spaceId: string;
}

export async function setThreadSpace(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  target: SpaceMoveTarget | null,
  fromSpaceId: string | null,
): Promise<SpaceMoveRefusal | undefined> {
  const executor = app.sql;
  return await withThreadMutationLock(executor, conversationId, async () => {
    const db = executor.db();
    const [moving] = await db
      .select({
        spaceId: rootSpaceIdSql(juniorThreads),
        visibility: juniorThreads.visibility,
      })
      .from(juniorThreads)
      .where(
        and(
          eq(juniorThreads.conversationId, conversationId),
          eq(juniorThreads.kind, "thread"),
          or(
            and(
              isNull(juniorThreads.parentConversationId),
              not(isSpaceRoot(juniorThreads)),
            ),
            inArray(
              juniorThreads.parentConversationId,
              db
                .select({ id: spaceParent.conversationId })
                .from(spaceParent)
                .where(isSpaceRoot(spaceParent)),
            ),
          ),
        ),
      )
      .limit(1);
    if (!moving) return "not_found";
    if (moving.spaceId !== fromSpaceId) return "moved";
    if (moving.visibility !== "public") return "private";
    let place: { destinationId: string | null; location: Location | null };
    if (target) {
      const [root] = await db
        .select({
          destinationId: juniorThreads.destinationId,
          location: juniorThreads.location,
          visibility: juniorThreads.visibility,
        })
        .from(juniorThreads)
        .where(
          and(
            eq(juniorThreads.conversationId, target.rootConversationId),
            eq(juniorThreads.spaceId, target.spaceId),
          ),
        );
      if (!root) return "not_found";
      if (root.visibility !== "public") return "private_space";
      place = root;
    } else {
      const own = await upsertDestination(
        db,
        destinationUpsertFromDestination({
          conversationId,
          destination: ownLocalDestination(conversationId),
          visibility: "public",
        }),
        Date.now(),
      );
      place = { destinationId: own?.id ?? null, location: null };
    }
    await db
      .update(juniorThreads)
      .set({
        rootConversationId: target?.rootConversationId ?? conversationId,
        destinationId: place.destinationId,
        location: place.location,
        detailVersion: nextDetailVersion,
      })
      .where(
        inArray(
          juniorThreads.conversationId,
          sql`(select ${threadSubtreeColumns.conversationId} from ${threadSubtree([conversationId])})`,
        ),
      );
    await db
      .update(juniorThreads)
      .set({
        parentConversationId: target?.rootConversationId ?? null,
        ...(target
          ? {
              agentConfig: sql`coalesce(${juniorThreads.agentConfig}, '{}'::jsonb)`,
            }
          : undefined),
        detailVersion: nextDetailVersion,
      })
      .where(eq(juniorThreads.conversationId, conversationId));
    return undefined;
  });
}
