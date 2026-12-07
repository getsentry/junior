import type { User } from "@sentry/junior-plugin-api";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { setArchivedAt } from "@/conversations/sql/conversation-tree";
import { touchConversationDetail } from "@/conversations/sql/detail-version";
import { isSpaceRoot } from "@/chat/spaces/tree-space";
import type { JuniorDatabase, JuniorSqlExecutor } from "@/db/db";
import {
  juniorConversationParticipants,
  juniorConversations,
  juniorUsers,
} from "@/db/schema";
import { throwApiError } from "@/api/http";
import type {
  ConversationInviteBody,
  ConversationInviteResponse,
  ConversationLeaveResponse,
  ConversationJoinResponse,
} from "./schema/participation";
import {
  canInviteToConversation,
  leaveEndsAccess,
  readableSlackTeamId,
  readConversationAccessFromSql,
} from "./access";

/*
 * Join and Leave: archive applies to everyone, so a person drops a shared
 * root from only their own feed by leaving it. Entry points act only on the
 * signed-in person or the Turn actor, and only Invite adds another person.
 * When the last joined Participant leaves, the tree is archived for
 * everyone; root row locks order it against a concurrent mention or pin.
 */

/** Why a person cannot join or leave a Conversation. */
export type JoinLeaveRefusal = "not_participant" | "not_root";

const NOT_ROOT_MESSAGE =
  "Only a root conversation can be joined or left. Use the root.";

/**
 * The viewer joins a public root, or rejoins a root they left. Only Invite
 * adds someone to a private root that they left.
 */
export async function joinConversation(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
): Promise<ConversationJoinResponse> {
  return throwJoinLeaveRefusal(
    await joinConversationAs(app, viewer, conversationId),
  );
}

/** The person joins a root Conversation, as `joinConversation` does. */
export async function joinConversationAs(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
): Promise<ConversationJoinResponse | JoinLeaveRefusal> {
  return await setJoined(app, person, conversationId, true);
}

/** Throw the API error for a refusal, or return the result. */
function throwJoinLeaveRefusal<T extends object>(
  result: T | JoinLeaveRefusal,
): T {
  if (typeof result !== "string") return result;
  if (result === "not_root") throwApiError(409, NOT_ROOT_MESSAGE);
  throwApiError(404, "Conversation not found.");
}

/**
 * Put a root Conversation in a person's feed, or take it out, and return
 * the root's archive time. Every caller passes the person who asked, so
 * nobody changes another person's feed.
 */
async function setJoined(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
  joined: boolean,
): Promise<ConversationJoinResponse | JoinLeaveRefusal> {
  const access = (
    await readConversationAccessFromSql(app.sql.db(), [conversationId], person)
  ).get(conversationId);
  // A person joins a public root explicitly. A Message on the web does not
  // add its author.
  const joins = joined && access?.visibility === "public";
  if (!access || (!access.isParticipant && !joins)) return "not_participant";
  if (access.rootConversationId !== conversationId) return "not_root";
  const rootConversationId = conversationId;
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    // Join, Leave, pins, archives, and Turns in the root itself all lock the
    // root row, so they run one at a time. `no key update` does not block a
    // Turn in a child that adds a participant or child row (a foreign key to
    // the root), so this transaction never waits on a lock that such a Turn
    // waits on, and the two cannot deadlock.
    const [root] = await db
      .select({
        archivedAt: juniorConversations.archivedAt,
        lastActivityAt: juniorConversations.lastActivityAt,
      })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, rootConversationId))
      .for("no key update");
    if (!root) return "not_participant";
    const leftAt = joined ? null : new Date();
    // The detail ETag and the feed version read `leftAt` on each request.
    // oxlint-disable-next-line junior/touch-conversation-detail -- see above.
    await db
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: root.lastActivityAt,
        rootConversationId,
        leftAt,
        userId: person.id,
      })
      .onConflictDoUpdate({
        target: [
          juniorConversationParticipants.userId,
          juniorConversationParticipants.rootConversationId,
        ],
        set: joined
          ? { leftAt }
          : { leftAt, pinnedAt: null, pinPosition: null },
      });
    if (joined || root.archivedAt) {
      return { archivedAt: root.archivedAt?.toISOString() ?? null };
    }
    return {
      archivedAt: await archiveWhenNobodyJoined(db, rootConversationId),
    };
  });
}

/**
 * The viewer leaves a Conversation. In a private Conversation with its own
 * Participant list, this also ends access. Nobody removes another person.
 */
export async function leaveConversation(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
): Promise<ConversationLeaveResponse> {
  return throwJoinLeaveRefusal(
    await leaveConversationAs(app, viewer, conversationId),
  );
}

/** The person leaves a root Conversation, as `leaveConversation` does. */
export async function leaveConversationAs(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
): Promise<ConversationLeaveResponse | JoinLeaveRefusal> {
  const access = (
    await readConversationAccessFromSql(app.sql.db(), [conversationId], person)
  ).get(conversationId);
  const rootConversationId = access?.rootConversationId;
  if (!rootConversationId || !access.isParticipant) return "not_participant";
  if (rootConversationId !== conversationId) return "not_root";
  // Where the Conversation is public, or a Slack channel decides who reads
  // it, Leave only takes it out of the person's feed.
  if (!leaveEndsAccess(access)) {
    return await setJoined(app, person, conversationId, false);
  }
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    // Lock the root as a feed-only Leave does, so a last-Participant archive
    // and a concurrent Invite are ordered.
    const [root] = await db
      .select({ archivedAt: juniorConversations.archivedAt })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, rootConversationId))
      .for("no key update");
    if (!root) return "not_participant";
    await db
      .delete(juniorConversationParticipants)
      .where(
        and(
          eq(
            juniorConversationParticipants.rootConversationId,
            rootConversationId,
          ),
          eq(juniorConversationParticipants.userId, person.id),
        ),
      );
    // The root's detail lists its Participants.
    await touchConversationDetail(db, [rootConversationId]);
    if (root.archivedAt) return { archivedAt: root.archivedAt.toISOString() };
    return {
      archivedAt: await archiveWhenNobodyJoined(db, rootConversationId),
    };
  });
}

/**
 * Archive the tree for everyone when no Participant still has it in their
 * feed. Returns the archive time, or null when a joined Participant
 * remains. Runs under the root's row lock. A Space root's tree is its whole
 * Space, which only a Space archive ends, so it never archives here.
 */
async function archiveWhenNobodyJoined(
  db: JuniorDatabase,
  rootConversationId: string,
): Promise<string | null> {
  const [spaceRoot] = await db
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(
      and(
        eq(juniorConversations.conversationId, rootConversationId),
        isSpaceRoot(juniorConversations),
      ),
    );
  if (spaceRoot) return null;
  if (await hasJoinedParticipant(db, rootConversationId)) return null;
  const archivedAt = new Date();
  // Archive the root and each descendant that is not archived, so an
  // archived descendant keeps its own time. The guard runs on the latest
  // row, so a descendant that a Turn restores while this waits is archived
  // too. A child that a Turn adds while this runs stays unarchived, and its
  // next Message restores the root.
  await setArchivedAt(
    db,
    inConversationTree(rootConversationId),
    archivedAt,
    isNull(juniorConversations.archivedAt),
  );
  // The archive waited for each Turn in a child that held its row. Such a
  // Turn can join someone, so check again and undo the archive if it
  // did. A Turn that starts later sees the archive and restores it.
  if (await hasJoinedParticipant(db, rootConversationId)) {
    // Restore only what this archive wrote.
    await setArchivedAt(
      db,
      inConversationTree(rootConversationId),
      null,
      eq(juniorConversations.archivedAt, archivedAt),
    );
    return null;
  }
  return archivedAt.toISOString();
}

/**
 * Invite a User into a Conversation's feed. An existing Participant keeps
 * their row, so Invite does not undo their Leave. An archived root
 * refuses Invite, because a restore is for everyone.
 */
export async function inviteToConversation(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  body: ConversationInviteBody,
): Promise<ConversationInviteResponse> {
  const db = app.sql.db();
  const conversation = await readInvitableConversation(
    db,
    viewer,
    conversationId,
  );
  if (!conversation) throwApiError(404, "Conversation not found.");
  const [user] = await db
    .select({ id: juniorUsers.id })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, body.userId))
    .limit(1);
  if (!user) throwApiError(404, "Person not found.");
  const added = await addInvitedParticipants(
    app.sql,
    conversation.rootConversationId,
    [user.id],
    { refuseArchived: true },
  );
  return { added: added > 0 };
}

/**
 * The root, visibility, and Slack workspace of a Conversation that the
 * viewer may Invite people to.
 */
async function readInvitableConversation(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
): Promise<
  | {
      rootConversationId: string;
      slackTeamId: string | undefined;
      visibility: "private" | "public";
    }
  | undefined
> {
  const access = (
    await readConversationAccessFromSql(db, [conversationId], viewer)
  ).get(conversationId);
  const rootConversationId = access?.rootConversationId;
  if (!rootConversationId || !canInviteToConversation(access)) {
    // A reader of a public root may Invite once they Join it.
    if (access?.canViewPrivateContent && !access.isParticipant) {
      throwApiError(
        403,
        "Only participants can invite people. Join the conversation first.",
      );
    }
    return undefined;
  }
  return {
    rootConversationId,
    slackTeamId: readableSlackTeamId(access),
    visibility: access.visibility === "public" ? "public" : "private",
  };
}

/** Add each User as a joined Participant of the root. */
async function addInvitedParticipants(
  executor: JuniorSqlExecutor,
  rootConversationId: string,
  userIds: readonly string[],
  options: { refuseArchived: boolean },
): Promise<number> {
  return await executor.transaction(async () => {
    const db = executor.db();
    // Lock the root as a Leave does, so a last-Participant archive either
    // sees these Participants or happens before them.
    const [root] = await db
      .select({
        archivedAt: juniorConversations.archivedAt,
        lastActivityAt: juniorConversations.lastActivityAt,
      })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, rootConversationId))
      .for("no key update");
    if (!root) throwApiError(404, "Conversation not found.");
    if (options.refuseArchived && root.archivedAt) {
      throwApiError(409, "Conversation is archived.");
    }
    const added = await db
      .insert(juniorConversationParticipants)
      .values(
        userIds.map((userId) => ({
          lastMessageAt: root.lastActivityAt,
          rootConversationId,
          leftAt: null,
          userId,
        })),
      )
      .onConflictDoNothing()
      .returning({ userId: juniorConversationParticipants.userId });
    // The root's detail lists its Participants.
    if (added.length > 0) {
      await touchConversationDetail(db, [rootConversationId]);
    }
    return added.length;
  });
}

/** True when a Participant who has not left still has the root. */
async function hasJoinedParticipant(
  db: JuniorDatabase,
  rootConversationId: string,
): Promise<boolean> {
  const [participant] = await db
    .select({ userId: juniorConversationParticipants.userId })
    .from(juniorConversationParticipants)
    .where(
      and(
        eq(
          juniorConversationParticipants.rootConversationId,
          rootConversationId,
        ),
        isNull(juniorConversationParticipants.leftAt),
      ),
    )
    .limit(1);
  return Boolean(participant);
}

function inConversationTree(rootConversationId: string) {
  return sql`(${eq(juniorConversations.conversationId, rootConversationId)} or ${eq(juniorConversations.rootConversationId, rootConversationId)})`;
}
