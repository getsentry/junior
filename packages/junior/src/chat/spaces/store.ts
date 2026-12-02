/**
 * Spaces (`design/spaces.md`). A Space's members are the Participants of its
 * root Conversation, which join and leave it as any root. Any signed-in person
 * can read a public Space. Only members read a private Space, and only members
 * change a Space.
 */
import type { AppContext } from "@/app/context-types";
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
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import { isPublicConversation } from "@/chat/conversations/sql/privacy";
import { spaceRootIds } from "@/chat/spaces/tree-space";
import { setConversationTitle } from "@/chat/conversations/sql/title";
import {
  recordWebConversationActivity,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import {
  juniorConversationParticipants,
  juniorConversations,
  juniorSpaces,
} from "@/db/schema";
import { subqueries } from "@/db/subqueries";

/** One Space, as one viewer sees it. */
export interface Space {
  id: string;
  name: string;
  instructions: string | null;
  visibility: ConversationPrivacy;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  memberCount: number;
  viewerIsMember: boolean;
  /** The Space's root Conversation, which Junior creates with the Space. */
  rootConversationId: string;
}

/** Which Spaces a list returns. */
export interface SpaceListFilter {
  /** `member` returns only the viewer's Spaces. `all` returns every Space. */
  membership: "all" | "member";
  archived: boolean;
}

const spaceRoot = alias(juniorConversations, "space_root");
const participants = juniorConversationParticipants;

// Members are the root's subscribed Participants, as `viewerMembership`.
function memberCountSql() {
  return subqueries
    .select({ value: count() })
    .from(participants)
    .where(
      and(
        eq(participants.rootConversationId, spaceRoot.conversationId),
        isNull(participants.unsubscribedAt),
      ),
    );
}

/**
 * The viewer's Participant row on the Space's root. With `subscribed`, only
 * while the root is in their feed: a member who leaves a public Space keeps
 * the row, like any public root, but is no longer a member.
 */
function viewerMembership(
  viewerUserId: string,
  options?: { subscribed: true },
) {
  return subqueries
    .select({ one: participants.userId })
    .from(participants)
    .where(
      and(
        eq(participants.rootConversationId, spaceRoot.conversationId),
        eq(participants.userId, viewerUserId),
        options?.subscribed ? isNull(participants.unsubscribedAt) : undefined,
      ),
    );
}

async function selectSpaces(
  app: Pick<AppContext, "sql">,
  viewerUserId: string,
  where: SQL | undefined,
): Promise<Space[]> {
  const rows = await app.sql
    .db()
    .select({
      id: juniorSpaces.id,
      // A Space's name, visibility, and archive are its root's.
      name: sql<string>`coalesce(${spaceRoot.title}, '')`,
      instructions: juniorSpaces.instructions,
      visibility: sql<ConversationPrivacy>`coalesce(${spaceRoot.visibility}, 'private')`,
      createdAt: juniorSpaces.createdAt,
      updatedAt: juniorSpaces.updatedAt,
      archivedAt: spaceRoot.archivedAt,
      memberCount: sql<number>`(${memberCountSql()})`.mapWith(Number),
      viewerIsMember: sql<boolean>`${exists(
        viewerMembership(viewerUserId, { subscribed: true }),
      )}`.mapWith(Boolean),
      rootConversationId: spaceRoot.conversationId,
    })
    .from(juniorSpaces)
    .innerJoin(spaceRoot, eq(spaceRoot.spaceId, juniorSpaces.id))
    // A private Space is readable only by its members.
    .where(
      and(
        where,
        or(
          isPublicConversation(spaceRoot),
          exists(viewerMembership(viewerUserId)),
        ),
      ),
    )
    .orderBy(asc(spaceRoot.title), asc(juniorSpaces.id));
  return rows;
}

/** Return the Spaces that match the filter, by name. */
export async function listSpaces(
  app: Pick<AppContext, "sql">,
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
        ? exists(viewerMembership(viewerUserId, { subscribed: true }))
        : undefined,
    ),
  );
}

/** Return one Space, or nothing when it does not exist. */
export async function readSpace(
  app: Pick<AppContext, "sql">,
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

/**
 * Create a Space and its root Conversation, a `thread`. The root holds the
 * Space's name and visibility. The creator is the root's first Actor, so
 * they are its first Participant and the Space's first member.
 */
export async function createSpace(
  app: Pick<AppContext, "sql" | "stores">,
  args: {
    creator: Pick<User, "displayName" | "email" | "id">;
    name: string;
    instructions: string | null;
    visibility: ConversationPrivacy;
  },
): Promise<Space> {
  const executor = app.sql;
  const id = randomUUID();
  const now = new Date();
  await executor.db().insert(juniorSpaces).values({
    id,
    instructions: args.instructions,
    createdByUserId: args.creator.id,
    createdAt: now,
    updatedAt: now,
  });
  try {
    await recordWebConversationActivity(app, {
      actor: webActorFromUser(args.creator),
      conversationId: `local:web:${randomUUID()}`,
      nowMs: now.getTime(),
      rootSpaceId: id,
      rootTitle: args.name,
      rootVisibility: args.visibility,
    });
  } catch (error) {
    // The root's writes do not share a transaction with the Space. A Space
    // with no root cannot be read, so it goes away with the failed request.
    await executor
      .db()
      .delete(juniorSpaces)
      .where(and(eq(juniorSpaces.id, id), not(exists(spaceRootIds(id)))));
    throw error;
  }
  const space = await readSpace(app, args.creator.id, id);
  if (!space) throw new Error("The Space was not saved");
  return space;
}

/**
 * Change the name or instructions of a Space. Its name is its root's title,
 * so a rename renames the root as any rename does. Its visibility is set
 * when it is created and never changes.
 */
export async function updateSpace(
  app: Pick<AppContext, "sql">,
  spaceId: string,
  changes: {
    name?: string | undefined;
    instructions?: string | null | undefined;
  },
): Promise<void> {
  const executor = app.sql;
  // One transaction, so a failed rename does not keep new instructions.
  await executor.transaction(async () => {
    if (changes.name !== undefined) {
      const [root] = await executor
        .db()
        .select({ id: juniorConversations.conversationId })
        .from(juniorConversations)
        .where(eq(juniorConversations.spaceId, spaceId))
        .limit(1);
      if (root) await setConversationTitle(executor, root.id, changes.name);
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
