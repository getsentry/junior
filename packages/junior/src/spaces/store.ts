import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { randomUUID } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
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
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import { isPublicThread } from "@/threads/sql/privacy";
import { makeSpaceRoot } from "@/spaces/space-root";
import type { SpaceKind } from "./schema/space";
import { setThreadTitle } from "@/threads/sql/title";
import { webActorFromUser } from "@/chat/actor";
import { recordWebThreadActivity } from "@/threads/actions/web-input";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorSpaces,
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

export async function createSpace(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: {
    creator: Pick<User, "displayName" | "email" | "id">;
    name: string;
    instructions: string | null;
    visibility: ThreadPrivacy;
    kind?: SpaceKind;
  },
): Promise<Space> {
  const threadId = `local:web:${randomUUID()}`;
  const id = await app.sql.transaction(async () => {
    await recordWebThreadActivity(app, {
      actor: webActorFromUser(args.creator),
      threadId,
      nowMs: Date.now(),
      rootTitle: args.name,
      rootVisibility: args.visibility,
    });
    return await makeSpaceRoot(app, {
      threadId,
      creatorUserId: args.creator.id,
      instructions: args.instructions,
      kind: args.kind,
    });
  });
  const space = id ? await readSpace(app, args.creator.id, id) : undefined;
  if (!space) throw new Error("The Space was not saved");
  return space;
}

export async function updateSpace(
  app: Pick<BaseContext, "sql">,
  spaceId: string,
  changes: {
    name?: string | undefined;
    instructions?: string | null | undefined;
  },
): Promise<void> {
  const executor = app.sql;
  await executor.transaction(async () => {
    if (changes.name !== undefined) {
      const [root] = await executor
        .db()
        .select({ id: juniorThreads.threadId })
        .from(juniorThreads)
        .where(eq(juniorThreads.spaceId, spaceId))
        .limit(1);
      if (root) await setThreadTitle(executor, root.id, changes.name);
    }
    await executor
      .db()
      .update(juniorSpaces)
      .set({
        ...(changes.instructions !== undefined
          ? { instructions: changes.instructions }
          : undefined),
        updatedAt: new Date(),
      })
      .where(eq(juniorSpaces.id, spaceId));
  });
}
