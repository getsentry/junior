import type { User } from "@sentry/junior-plugin-api";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { setArchivedAt } from "@/threads/sql/thread-tree";
import { touchThreadDetail } from "@/threads/sql/detail-version";
import { isSpaceRoot } from "@/spaces/tree-space";
import type { JuniorDatabase, JuniorSqlExecutor } from "@/db/db";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorUsers,
} from "@/db/schema";
import { throwApiError } from "@/api/http";
import type {
  ThreadInviteBody,
  ThreadInviteResponse,
  ThreadLeaveResponse,
  ThreadJoinResponse,
} from "./schema/participation";
import {
  canInviteToThread,
  leaveEndsAccess,
  readableSlackTeamId,
  readThreadAccessFromSql,
} from "./access";

export type JoinLeaveRefusal = "not_participant" | "not_root";

const NOT_ROOT_MESSAGE =
  "Only a root conversation can be joined or left. Use the root.";

export async function joinThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
): Promise<ThreadJoinResponse> {
  return throwJoinLeaveRefusal(await joinThreadAs(app, viewer, conversationId));
}

export async function joinThreadAs(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
): Promise<ThreadJoinResponse | JoinLeaveRefusal> {
  return await setJoined(app, person, conversationId, true);
}

function throwJoinLeaveRefusal<T extends object>(
  result: T | JoinLeaveRefusal,
): T {
  if (typeof result !== "string") return result;
  if (result === "not_root") throwApiError(409, NOT_ROOT_MESSAGE);
  throwApiError(404, "Conversation not found.");
}

async function setJoined(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
  joined: boolean,
): Promise<ThreadJoinResponse | JoinLeaveRefusal> {
  const access = (
    await readThreadAccessFromSql(app.sql.db(), [conversationId], person)
  ).get(conversationId);
  const joins = joined && access?.visibility === "public";
  if (!access || (!access.isParticipant && !joins)) return "not_participant";
  if (access.rootConversationId !== conversationId) return "not_root";
  const rootConversationId = conversationId;
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const [root] = await db
      .select({
        archivedAt: juniorThreads.archivedAt,
        lastActivityAt: juniorThreads.lastActivityAt,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, rootConversationId))
      .for("no key update");
    if (!root) return "not_participant";
    const leftAt = joined ? null : new Date();
    // oxlint-disable-next-line junior/touch-conversation-detail -- see above.
    await db
      .insert(juniorThreadParticipants)
      .values({
        lastMessageAt: root.lastActivityAt,
        rootConversationId,
        leftAt,
        userId: person.id,
      })
      .onConflictDoUpdate({
        target: [
          juniorThreadParticipants.userId,
          juniorThreadParticipants.rootConversationId,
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

export async function leaveThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
): Promise<ThreadLeaveResponse> {
  return throwJoinLeaveRefusal(
    await leaveThreadAs(app, viewer, conversationId),
  );
}

export async function leaveThreadAs(
  app: Pick<AppContext, "sql">,
  person: User,
  conversationId: string,
): Promise<ThreadLeaveResponse | JoinLeaveRefusal> {
  const access = (
    await readThreadAccessFromSql(app.sql.db(), [conversationId], person)
  ).get(conversationId);
  const rootConversationId = access?.rootConversationId;
  if (!rootConversationId || !access.isParticipant) return "not_participant";
  if (rootConversationId !== conversationId) return "not_root";
  if (!leaveEndsAccess(access)) {
    return await setJoined(app, person, conversationId, false);
  }
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const [root] = await db
      .select({ archivedAt: juniorThreads.archivedAt })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, rootConversationId))
      .for("no key update");
    if (!root) return "not_participant";
    await db
      .delete(juniorThreadParticipants)
      .where(
        and(
          eq(juniorThreadParticipants.rootConversationId, rootConversationId),
          eq(juniorThreadParticipants.userId, person.id),
        ),
      );
    await touchThreadDetail(db, [rootConversationId]);
    if (root.archivedAt) return { archivedAt: root.archivedAt.toISOString() };
    return {
      archivedAt: await archiveWhenNobodyJoined(db, rootConversationId),
    };
  });
}

async function archiveWhenNobodyJoined(
  db: JuniorDatabase,
  rootConversationId: string,
): Promise<string | null> {
  const [spaceRoot] = await db
    .select({ id: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.conversationId, rootConversationId),
        isSpaceRoot(juniorThreads),
      ),
    );
  if (spaceRoot) return null;
  if (await hasJoinedParticipant(db, rootConversationId)) return null;
  const archivedAt = new Date();
  await setArchivedAt(
    db,
    inThreadTree(rootConversationId),
    archivedAt,
    isNull(juniorThreads.archivedAt),
  );
  if (await hasJoinedParticipant(db, rootConversationId)) {
    await setArchivedAt(
      db,
      inThreadTree(rootConversationId),
      null,
      eq(juniorThreads.archivedAt, archivedAt),
    );
    return null;
  }
  return archivedAt.toISOString();
}

export async function inviteToThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  body: ThreadInviteBody,
): Promise<ThreadInviteResponse> {
  const db = app.sql.db();
  const conversation = await readInvitableThread(db, viewer, conversationId);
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

async function readInvitableThread(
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
    await readThreadAccessFromSql(db, [conversationId], viewer)
  ).get(conversationId);
  const rootConversationId = access?.rootConversationId;
  if (!rootConversationId || !canInviteToThread(access)) {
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

async function addInvitedParticipants(
  executor: JuniorSqlExecutor,
  rootConversationId: string,
  userIds: readonly string[],
  options: { refuseArchived: boolean },
): Promise<number> {
  return await executor.transaction(async () => {
    const db = executor.db();
    const [root] = await db
      .select({
        archivedAt: juniorThreads.archivedAt,
        lastActivityAt: juniorThreads.lastActivityAt,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, rootConversationId))
      .for("no key update");
    if (!root) throwApiError(404, "Conversation not found.");
    if (options.refuseArchived && root.archivedAt) {
      throwApiError(409, "Conversation is archived.");
    }
    const added = await db
      .insert(juniorThreadParticipants)
      .values(
        userIds.map((userId) => ({
          lastMessageAt: root.lastActivityAt,
          rootConversationId,
          leftAt: null,
          userId,
        })),
      )
      .onConflictDoNothing()
      .returning({ userId: juniorThreadParticipants.userId });
    if (added.length > 0) {
      await touchThreadDetail(db, [rootConversationId]);
    }
    return added.length;
  });
}

async function hasJoinedParticipant(
  db: JuniorDatabase,
  rootConversationId: string,
): Promise<boolean> {
  const [participant] = await db
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.rootConversationId, rootConversationId),
        isNull(juniorThreadParticipants.leftAt),
      ),
    )
    .limit(1);
  return Boolean(participant);
}

function inThreadTree(rootConversationId: string) {
  return sql`(${eq(juniorThreads.conversationId, rootConversationId)} or ${eq(juniorThreads.rootConversationId, rootConversationId)})`;
}
