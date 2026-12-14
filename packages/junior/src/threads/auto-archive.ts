import type { User } from "@sentry/junior-plugin-api";
import { threadIsActiveSql } from "@/threads/sql/status";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { logInfo } from "@/chat/logging";
import {
  isThreadWorkDone,
  listThreadWork,
} from "@/chat/plugins/unfinished-work";
import { setArchivedAt } from "@/threads/sql/thread-tree";
import type { ArchiveThreadsResponse } from "./schema/archive";
import { resolveRootThreadId } from "@/threads/sql/participants";
import { isSpaceRoot } from "@/spaces/tree-space";
import { OPEN_TODO_STATUSES } from "@/chat/todos/types";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorTodos,
  juniorUsers,
} from "@/db/schema";
import { AUTO_ARCHIVE_DEFAULT_GRACE_HOURS } from "@/db/schema/users";
import { throwApiError } from "@/api/http";
import { readThreadAccessFromSql } from "./access";
import { readUserSettings } from "@/api/user-settings";
import { readLastUserMessageAtByThread } from "./user-message-activity";
import { subqueries } from "@/db/subqueries";

const HOUR_MS = 60 * 60 * 1000;

const AUTO_ARCHIVE_PAGE_SIZE = 500;

type ArchiveRun = {
  graceHours: number;
  kind: "manual" | "scheduled";
  now: Date;
  userId: string;
};

function runOptsIn(run: ArchiveRun): SQL {
  return run.kind === "scheduled"
    ? sql`coalesce(${juniorThreadParticipants.autoArchive}, ${juniorUsers.autoArchiveDefault}) = true`
    : sql`${juniorThreadParticipants.autoArchive} is distinct from false`;
}

function runCutoff(run: ArchiveRun): Date {
  return new Date(run.now.getTime() - run.graceHours * HOUR_MS);
}

function treeIsQuiet(run: ArchiveRun) {
  const active = subqueries
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        or(
          eq(
            juniorThreads.conversationId,
            juniorThreadParticipants.rootConversationId,
          ),
          eq(
            juniorThreads.rootConversationId,
            juniorThreadParticipants.rootConversationId,
          ),
        ),
        or(
          ne(juniorThreads.executionStatus, "idle"),
          threadIsActiveSql(juniorThreads),
          gt(
            sql`coalesce(${juniorThreads.stoppedAt}, ${juniorThreads.lastActivityAt})`,
            runCutoff(run),
          ),
        ),
      ),
    );
  return sql`not exists (${active})`;
}

function treeNeedsNoOne() {
  const assignedToPerson = subqueries
    .select({ id: juniorTodos.id })
    .from(juniorTodos)
    .where(
      and(
        eq(juniorTodos.conversationId, juniorThreads.conversationId),
        isNotNull(juniorTodos.assigneeUserId),
        inArray(juniorTodos.status, OPEN_TODO_STATUSES),
      ),
    );
  const needing = subqueries
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        or(
          eq(
            juniorThreads.conversationId,
            juniorThreadParticipants.rootConversationId,
          ),
          and(
            eq(
              juniorThreads.rootConversationId,
              juniorThreadParticipants.rootConversationId,
            ),
            isNull(juniorThreads.archivedAt),
          ),
        ),
        or(
          inArray(juniorThreads.status, ["needs_input", "failed"]),
          sql`exists (${assignedToPerson})`,
        ),
      ),
    );
  return sql`not exists (${needing})`;
}

function noParticipantKeepsRoot() {
  const keeper = alias(juniorThreadParticipants, "keeping_participant");
  const keeping = subqueries
    .select({ userId: keeper.userId })
    .from(keeper)
    .where(
      and(
        eq(
          keeper.rootConversationId,
          juniorThreadParticipants.rootConversationId,
        ),
        isNull(keeper.leftAt),
        or(isNotNull(keeper.pinnedAt), eq(keeper.autoArchive, false)),
      ),
    );
  return sql`not exists (${keeping})`;
}

function rootIsArchivable() {
  const root = alias(juniorThreads, "archive_root");
  const eligible = subqueries
    .select({ conversationId: root.conversationId })
    .from(root)
    .where(
      and(
        eq(root.conversationId, juniorThreadParticipants.rootConversationId),
        isNull(root.archivedAt),
        not(isSpaceRoot(root)),
      ),
    );
  return sql`exists (${eligible})`;
}

function archivableRow(run: ArchiveRun) {
  return and(
    eq(juniorThreadParticipants.userId, run.userId),
    isNull(juniorThreadParticipants.leftAt),
    rootIsArchivable(),
    noParticipantKeepsRoot(),
    lte(juniorThreadParticipants.lastMessageAt, runCutoff(run)),
    runOptsIn(run),
    run.kind === "scheduled"
      ? sql`${juniorUsers.autoArchiveGraceHours} <= ${run.graceHours}`
      : undefined,
    treeIsQuiet(run),
    treeNeedsNoOne(),
  );
}

type CandidateCursor = { lastMessageAt: string; rootConversationId: string };

async function selectCandidateRoots(
  db: JuniorDatabase,
  run: ArchiveRun,
  after?: CandidateCursor,
) {
  return await db
    .select({
      lastMessageAt: sql<string>`${juniorThreadParticipants.lastMessageAt}::text`,
      rootConversationId: juniorThreadParticipants.rootConversationId,
    })
    .from(juniorThreadParticipants)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorThreadParticipants.userId))
    .where(
      and(
        archivableRow(run),
        after
          ? sql`(${juniorThreadParticipants.lastMessageAt}, ${juniorThreadParticipants.rootConversationId}) > (${after.lastMessageAt}::timestamptz, ${after.rootConversationId})`
          : undefined,
      ),
    )
    .orderBy(
      asc(juniorThreadParticipants.lastMessageAt),
      asc(juniorThreadParticipants.rootConversationId),
    )
    .limit(AUTO_ARCHIVE_PAGE_SIZE);
}

async function selectDoneRoots(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  db: JuniorDatabase,
  rootIds: string[],
  cutoffMs: number,
): Promise<string[]> {
  const work = await listThreadWork(app, rootIds);
  if (work.failed) return [];
  const assigned = new Set(work.assignedIds);
  const unfinished = new Set(work.unfinishedIds);
  const finished = work.assignedIds.filter(
    (id) =>
      !unfinished.has(id) &&
      isThreadWorkDone(
        { assignedWork: true, finishedWorkAt: work.finishedAtById[id] },
        cutoffMs,
      ),
  );
  const lastUserMessageAtById = await readLastUserMessageAtByThread(
    db,
    finished,
  );
  return rootIds.filter((id) =>
    isThreadWorkDone(
      {
        assignedWork: assigned.has(id),
        finishedWorkAt: work.finishedAtById[id],
        lastUserMessageAt: lastUserMessageAtById.get(id),
        unfinishedWork: unfinished.has(id),
      },
      cutoffMs,
    ),
  );
}

async function archiveRoots(
  db: JuniorDatabase,
  run: ArchiveRun,
  rootConversationIds: string[],
): Promise<string[]> {
  if (rootConversationIds.length === 0) return [];
  const archivable = subqueries
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorThreadParticipants.userId))
    .where(
      and(
        eq(
          juniorThreadParticipants.rootConversationId,
          juniorThreads.conversationId,
        ),
        archivableRow(run),
      ),
    );
  return await setArchivedAt(
    db,
    rootConversationIds,
    run.now,
    and(isNull(juniorThreads.archivedAt), sql`exists (${archivable})`),
  );
}

async function archiveUserDoneThreads(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  db: JuniorDatabase,
  run: ArchiveRun,
): Promise<{ archived: string[]; scanned: number }> {
  const cutoffMs = runCutoff(run).getTime();
  let after: CandidateCursor | undefined;
  const archived: string[] = [];
  let scanned = 0;
  /* oxlint-disable no-await-in-loop -- Each page starts after the last root of the page before. */
  for (;;) {
    const rows = await selectCandidateRoots(db, run, after);
    if (rows.length === 0) break;
    scanned += rows.length;
    const rootIds = rows.map((row) => row.rootConversationId);
    archived.push(
      ...(await archiveRoots(
        db,
        run,
        await selectDoneRoots(app, db, rootIds, cutoffMs),
      )),
    );
    if (rows.length < AUTO_ARCHIVE_PAGE_SIZE) break;
    after = rows.at(-1);
  }
  /* oxlint-enable no-await-in-loop */
  return { archived, scanned };
}

async function selectAutoArchiveUsers(db: JuniorDatabase) {
  const optedInConversation = subqueries
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .where(
      and(
        eq(juniorThreadParticipants.userId, juniorUsers.id),
        eq(juniorThreadParticipants.autoArchive, true),
        rootIsArchivable(),
      ),
    );
  return await db
    .select({
      graceHours: juniorUsers.autoArchiveGraceHours,
      id: juniorUsers.id,
    })
    .from(juniorUsers)
    .where(
      or(
        eq(juniorUsers.autoArchiveDefault, true),
        sql`exists (${optedInConversation})`,
      ),
    )
    .orderBy(asc(juniorUsers.id));
}

export async function runAutoArchiveSweep(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: { nowMs: number },
): Promise<{ archived: number; scanned: number }> {
  const db = app.sql.db();
  const now = new Date(args.nowMs);
  let archived = 0;
  let scanned = 0;
  for (const user of await selectAutoArchiveUsers(db)) {
    // oxlint-disable-next-line no-await-in-loop -- The sweep archives for one user at a time to keep database load low.
    const result = await archiveUserDoneThreads(app, db, {
      graceHours: user.graceHours,
      kind: "scheduled",
      now,
      userId: user.id,
    });
    archived += result.archived.length;
    scanned += result.scanned;
  }
  logInfo("auto_archive.sweep.completed", {
    "app.auto_archive.archived": archived,
    "app.auto_archive.scanned": scanned,
  });
  return { archived, scanned };
}

export async function archiveViewerDoneThreads(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  viewer: User,
): Promise<ArchiveThreadsResponse> {
  const settings = await readUserSettings(app, viewer.id);
  const now = new Date();
  const { archived } = await archiveUserDoneThreads(app, app.sql.db(), {
    graceHours:
      settings?.autoArchiveGraceHours ?? AUTO_ARCHIVE_DEFAULT_GRACE_HOURS,
    kind: "manual",
    now,
    userId: viewer.id,
  });
  const archivedAt = now.toISOString();
  return {
    threads: archived.map((threadId) => ({
      threadId,
      archivedAt,
    })),
  };
}

export async function setThreadAutoArchive(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  autoArchive: boolean,
): Promise<{ autoArchive: boolean }> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [conversationId], viewer);
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const rootConversationId = await resolveRootThreadId(app.sql, conversationId);
  const [root] = await db
    .select({ lastActivityAt: juniorThreads.lastActivityAt })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, rootConversationId))
    .limit(1);
  if (!root) throwApiError(404, "Conversation not found.");
  // oxlint-disable-next-line junior/touch-conversation-detail -- see above.
  await db
    .insert(juniorThreadParticipants)
    .values({
      autoArchive,
      lastMessageAt: root.lastActivityAt,
      rootConversationId,
      userId: viewer.id,
    })
    .onConflictDoUpdate({
      target: [
        juniorThreadParticipants.userId,
        juniorThreadParticipants.rootConversationId,
      ],
      set: { autoArchive },
    });
  return { autoArchive };
}
