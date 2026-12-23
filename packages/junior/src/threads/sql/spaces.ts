import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { Thread } from "@/threads/store";
import {
  and,
  asc,
  count,
  eq,
  exists,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ThreadPrivacy } from "@/records/thread-values";
import { isPublicThread } from "@/threads/sql/privacy";
import {
  juniorSpaces,
  juniorThreadParticipants,
  juniorThreads,
} from "@/db/schema";
import { subqueries } from "@/db/subqueries";

export interface Space {
  id: string;
  name: string;
  instructions: string | null;
  visibility: ThreadPrivacy;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  memberCount: number;
  viewerIsMember: boolean;
  rootThreadId: string;
}

export interface SpaceListFilter {
  membership: "all" | "member";
  archived: boolean;
}

const spaceRoot = alias(juniorThreads, "space_root");
const participants = juniorThreadParticipants;

function memberCountSql() {
  return subqueries
    .select({ value: count() })
    .from(participants)
    .where(
      and(
        eq(participants.rootThreadId, spaceRoot.threadId),
        isNull(participants.leftAt),
      ),
    );
}

function viewerMembership(viewerUserId: string, options?: { joined: true }) {
  return subqueries
    .select({ one: participants.userId })
    .from(participants)
    .where(
      and(
        eq(participants.rootThreadId, spaceRoot.threadId),
        eq(participants.userId, viewerUserId),
        options?.joined ? isNull(participants.leftAt) : undefined,
      ),
    );
}

async function selectSpaces(
  app: Pick<BaseContext, "sql">,
  viewerUserId: string,
  where: SQL | undefined,
): Promise<Space[]> {
  const rows = await app.sql
    .db()
    .select({
      id: juniorSpaces.id,
      name: sql<string>`coalesce(${spaceRoot.title}, '')`,
      instructions: juniorSpaces.instructions,
      visibility: sql<ThreadPrivacy>`coalesce(${spaceRoot.visibility}, 'private')`,
      createdAt: juniorSpaces.createdAt,
      updatedAt: juniorSpaces.updatedAt,
      archivedAt: spaceRoot.archivedAt,
      memberCount: sql<number>`(${memberCountSql()})`.mapWith(Number),
      viewerIsMember: sql<boolean>`${exists(
        viewerMembership(viewerUserId, { joined: true }),
      )}`.mapWith(Boolean),
      rootThreadId: spaceRoot.threadId,
    })
    .from(juniorSpaces)
    .innerJoin(spaceRoot, eq(spaceRoot.spaceId, juniorSpaces.id))
    .where(
      and(
        where,
        or(isPublicThread(spaceRoot), exists(viewerMembership(viewerUserId))),
      ),
    )
    .orderBy(asc(spaceRoot.title), asc(juniorSpaces.id));
  return rows;
}

export async function listSpaces(
  app: Pick<BaseContext, "sql">,
  viewerUserId: string,
  filter: SpaceListFilter,
): Promise<Space[]> {
  return await selectSpaces(
    app,
    viewerUserId,
    and(
      filter.archived
        ? isNotNull(spaceRoot.archivedAt)
        : isNull(spaceRoot.archivedAt),
      filter.membership === "member"
        ? exists(viewerMembership(viewerUserId, { joined: true }))
        : undefined,
    ),
  );
}

export async function readSpace(
  app: Pick<BaseContext, "sql">,
  viewerUserId: string,
  spaceId: string,
): Promise<Space | undefined> {
  const [space] = await selectSpaces(
    app,
    viewerUserId,
    eq(juniorSpaces.id, spaceId),
  );
  return space;
}

export async function getSpaceRoot(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  spaceId: string,
): Promise<Thread> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorThreads.threadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.spaceId, spaceId))
    .limit(1);
  const root = row
    ? await app.stores.threads.get({ threadId: row.id })
    : undefined;
  if (!root) throw new Error("The Space has no root Thread");
  return root;
}

const threadRoot = alias(juniorThreads, "thread_space_root");

export interface ThreadSpace {
  id: string;
  name: string;
  instructions: string | null;
}

export async function readThreadSpace(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<ThreadSpace | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      id: juniorSpaces.id,
      name: sql<string>`coalesce(${threadRoot.title}, '')`,
      instructions: juniorSpaces.instructions,
    })
    .from(juniorThreads)
    .innerJoin(
      threadRoot,
      eq(
        threadRoot.threadId,
        sql`coalesce(${juniorThreads.rootThreadId}, ${juniorThreads.threadId})`,
      ),
    )
    .innerJoin(juniorSpaces, eq(juniorSpaces.id, threadRoot.spaceId))
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row;
}
