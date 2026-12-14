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
  threadId: string,
): Promise<ThreadJoinResponse> {
  return throwJoinLeaveRefusal(await joinThreadAs(app, viewer, threadId));
}

export async function joinThreadAs(
  app: Pick<AppContext, "sql">,
  person: User,
  threadId: string,
): Promise<ThreadJoinResponse | JoinLeaveRefusal> {
  return await setJoined(app, person, threadId, true);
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
  threadId: string,
  joined: boolean,
): Promise<ThreadJoinResponse | JoinLeaveRefusal> {
  const access = (
    await readThreadAccessFromSql(app.sql.db(), [threadId], person)
  ).get(threadId);
  const joins = joined && access?.visibility === "public";
  if (!access || (!access.isParticipant && !joins)) return "not_participant";
  if (access.rootConversationId !== threadId) return "not_root";
  const rootThreadId = threadId;
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const [root] = await db
      .select({
        archivedAt: juniorThreads.archivedAt,
        lastActivityAt: juniorThreads.lastActivityAt,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, rootThreadId))
      .for("no key update");
    if (!root) return "not_participant";
    const leftAt = joined ? null : new Date();
    // oxlint-disable-next-line junior/touch-conversation-detail -- see above.
    await db
      .insert(juniorThreadParticipants)
      .values({
        lastMessageAt: root.lastActivityAt,
        rootConversationId: rootThreadId,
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
      archivedAt: await archiveWhenNobodyJoined(db, rootThreadId),
    };
  });
}

export async function leaveThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  threadId: string,
): Promise<ThreadLeaveResponse> {
  return throwJoinLeaveRefusal(await leaveThreadAs(app, viewer, threadId));
}

export async function leaveThreadAs(
  app: Pick<AppContext, "sql">,
  person: User,
  threadId: string,
): Promise<ThreadLeaveResponse | JoinLeaveRefusal> {
  const access = (
    await readThreadAccessFromSql(app.sql.db(), [threadId], person)
  ).get(threadId);
  const rootThreadId = access?.rootConversationId;
  if (!rootThreadId || !access.isParticipant) return "not_participant";
  if (rootThreadId !== threadId) return "not_root";
  if (!leaveEndsAccess(access)) {
    return await setJoined(app, person, threadId, false);
  }
  const executor = app.sql;
  return await executor.transaction(async () => {
    const db = executor.db();
    const [root] = await db
      .select({ archivedAt: juniorThreads.archivedAt })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, rootThreadId))
      .for("no key update");
    if (!root) return "not_participant";
    await db
      .delete(juniorThreadParticipants)
      .where(
        and(
          eq(juniorThreadParticipants.rootConversationId, rootThreadId),
          eq(juniorThreadParticipants.userId, person.id),
        ),
      );
    await touchThreadDetail(db, [rootThreadId]);
    if (root.archivedAt) return { archivedAt: root.archivedAt.toISOString() };
    return {
      archivedAt: await archiveWhenNobodyJoined(db, rootThreadId),
    };
  });
}

async function archiveWhenNobodyJoined(
  db: JuniorDatabase,
  rootThreadId: string,
): Promise<string | null> {
  const [spaceRoot] = await db
    .select({ id: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.conversationId, rootThreadId),
        isSpaceRoot(juniorThreads),
      ),
    );
  if (spaceRoot) return null;
  if (await hasJoinedParticipant(db, rootThreadId)) return null;
  const archivedAt = new Date();
  await setArchivedAt(
    db,
    inThreadTree(rootThreadId),
    archivedAt,
    isNull(juniorThreads.archivedAt),
  );
  if (await hasJoinedParticipant(db, rootThreadId)) {
    await setArchivedAt(
      db,
      inThreadTree(rootThreadId),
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
  threadId: string,
  body: ThreadInviteBody,
): Promise<ThreadInviteResponse> {
  const db = app.sql.db();
  const thread = await readInvitableThread(db, viewer, threadId);
  if (!thread) throwApiError(404, "Conversation not found.");
  const [user] = await db
    .select({ id: juniorUsers.id })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, body.userId))
    .limit(1);
  if (!user) throwApiError(404, "Person not found.");
  const added = await addInvitedParticipants(
    app.sql,
    thread.rootConversationId,
    [user.id],
    { refuseArchived: true },
  );
  return { added: added > 0 };
}

async function readInvitableThread(
  db: JuniorDatabase,
  viewer: User,
  threadId: string,
): Promise<
  | {
      rootConversationId: string;
      slackTeamId: string | undefined;
      visibility: "private" | "public";
    }
  | undefined
> {
  const access = (await readThreadAccessFromSql(db, [threadId], viewer)).get(
    threadId,
  );
  const rootThreadId = access?.rootConversationId;
  if (!rootThreadId || !canInviteToThread(access)) {
    if (access?.canViewPrivateContent && !access.isParticipant) {
      throwApiError(
        403,
        "Only participants can invite people. Join the conversation first.",
      );
    }
    return undefined;
  }
  return {
    rootConversationId: rootThreadId,
    slackTeamId: readableSlackTeamId(access),
    visibility: access.visibility === "public" ? "public" : "private",
  };
}

async function addInvitedParticipants(
  executor: JuniorSqlExecutor,
  rootThreadId: string,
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
      .where(eq(juniorThreads.conversationId, rootThreadId))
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
          rootConversationId: rootThreadId,
          leftAt: null,
          userId,
        })),
      )
      .onConflictDoNothing()
      .returning({ userId: juniorThreadParticipants.userId });
    if (added.length > 0) {
      await touchThreadDetail(db, [rootThreadId]);
    }
    return added.length;
  });
}

async function hasJoinedParticipant(
  db: JuniorDatabase,
  rootThreadId: string,
): Promise<boolean> {
  const [participant] = await db
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.rootConversationId, rootThreadId),
        isNull(juniorThreadParticipants.leftAt),
      ),
    )
    .limit(1);
  return Boolean(participant);
}

function inThreadTree(rootThreadId: string) {
  return sql`(${eq(juniorThreads.conversationId, rootThreadId)} or ${eq(juniorThreads.rootConversationId, rootThreadId)})`;
}
