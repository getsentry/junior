/**
 * Conversations in a Space (`design/spaces.md`). Only the Space's root stores
 * its Space. The Space's other Conversations are its children, and their child
 * agents are in the Space of their root, so none can disagree with it.
 */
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

/** The id and name that label a Conversation's Space. */
export interface SpaceRef {
  id: string;
  name: string;
}

/** Read the id and name of each Space, by id. A missing id has no entry. */
export async function readSpaceRefs(
  db: JuniorDatabase,
  spaceIds: Iterable<string>,
): Promise<Map<string, SpaceRef>> {
  const ids = [...new Set(spaceIds)];
  if (ids.length === 0) return new Map();
  // A Space's name is its root's title.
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

/** Why `setThreadSpace` did not move a Conversation. */
export type SpaceMoveRefusal =
  /** No movable Conversation has the id. */
  | "not_found"
  /** Another move changed its Space after the caller checked it. */
  | "moved"
  /** It is private. Private work never moves, so it never becomes public. */
  | "private"
  /** The Space is private. No Conversation moves into one. */
  | "private_space";

/** The Space that a move puts a Conversation in, with the Space's root. */
export interface SpaceMoveTarget {
  rootConversationId: string;
  spaceId: string;
}

/**
 * Put one public `thread`, a root with no Space or a Space root's child, in a
 * public Space, or take it out with null. In a Space it is a child of the
 * Space's root and stores its parent's Destination and Location, so a Slack
 * thread no longer gets its replies. Out of one it has its own Destination.
 * Child agents move with it. The caller checks who may leave `fromSpaceId`.
 */
export async function setThreadSpace(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  target: SpaceMoveTarget | null,
  fromSpaceId: string | null,
): Promise<SpaceMoveRefusal | undefined> {
  const executor = app.sql;
  // A write reads the Conversation under this lock, so no write from before
  // the move puts back its old parent or Destination.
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
          // A Space's root never moves.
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
    // The caller's membership check covers only the Space that it read.
    if (moving.spaceId !== fromSpaceId) return "moved";
    if (moving.visibility !== "public") return "private";
    let place: { destinationId: string | null; location: Location | null };
    if (target) {
      // The root's visibility is the Space's.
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
    // Its work joins the tree of its new parent, the Space root's or its own,
    // and takes that tree's Destination and Location. Each statement
    // reads the subtree once, when it starts.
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
        // A Space root's children are its child agents.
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
