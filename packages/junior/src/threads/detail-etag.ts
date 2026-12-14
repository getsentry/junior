import { createHash } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { and, asc, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import {
  threadSubtree,
  threadSubtreeColumns,
  type ThreadSubtreeMembers,
} from "@/threads/sql/subtree";
import { listedKind } from "@/threads/sql/listed";
import { slackAttachmentsVersionQuery } from "@/chat/slack/attachments";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { JUNIOR_VERSION } from "@/version";
import type { SpaceRef } from "@/spaces/threads";
import type { ThreadAccess, ThreadAccessReader } from "./access";
import { readThreadForks } from "./fork-links";
import { isForkable } from "./kind-behavior";
import {
  viewerMarksFromParticipant,
  type ThreadViewerMarks,
} from "./membership";
import { threadReadPositionQuery } from "./read-position";
import {
  threadRecordColumns,
  threadRecordFromRow,
  threadRecordJoins,
  type ThreadRecord,
} from "./record";
import type { ThreadReadPosition } from "./schema/read-position";

const detailViewer = alias(juniorUsers, "detail_viewer");
const forkSource = alias(juniorThreads, "detail_fork_source");
const fork = alias(juniorThreads, "detail_fork");
const agentTreeRoot = alias(juniorThreads, "detail_agent_tree_root");
const spaceRoot = alias(juniorThreads, "detail_space_root");

function agentTreeRootLabel(db: JuniorDatabase, rootConversationId: SQL) {
  return db
    .select({
      label: sql<string>`row(${agentTreeRoot.title}, ${agentTreeRoot.channelName})::text`,
    })
    .from(agentTreeRoot)
    .where(eq(agentTreeRoot.conversationId, rootConversationId));
}

const SUBTREE = "detail_subtree";

function subtreeDetailVersions(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  return db
    .select({
      conversationId:
        sql<string>`${threadSubtreeColumns.scopeConversationId}`.as(
          "conversation_id",
        ),
      conversations: sql<number>`count(*)::int`.as("conversations"),
      memberIds: sql<string[]>`array_agg(${juniorThreads.conversationId})`.as(
        "member_ids",
      ),
      version:
        sql<string>`coalesce(sum(${juniorThreads.detailVersion}), 0)::text`.as(
          "version",
        ),
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree(conversationIds),
      eq(threadSubtreeColumns.conversationId, juniorThreads.conversationId),
    )
    .groupBy(threadSubtreeColumns.scopeConversationId)
    .as(SUBTREE);
}

const versionThread = alias(juniorThreads, "version_conversation");
const versionFork = alias(juniorThreads, "version_fork");
const versionParticipant = alias(
  juniorThreadParticipants,
  "version_participant",
);
const versionUser = alias(juniorUsers, "version_user");

function viewerStateVersion(
  db: JuniorDatabase,
  conversationId: SQLWrapper,
  viewerId: string,
) {
  const root = db
    .select({
      id: sql<string>`coalesce(${versionThread.rootConversationId}, ${versionThread.conversationId})`,
    })
    .from(versionThread)
    .where(eq(versionThread.conversationId, conversationId));
  const participant = db
    .select({
      state: sql<string>`row(${versionParticipant.pinnedAt}, ${versionParticipant.pinPosition}, ${versionParticipant.autoArchive}, ${versionParticipant.leftAt})::text`,
    })
    .from(versionParticipant)
    .where(
      and(
        eq(versionParticipant.userId, viewerId),
        eq(versionParticipant.rootConversationId, sql`(${root})`),
      ),
    );
  const autoArchiveDefault = db
    .select({ value: versionUser.autoArchiveDefault })
    .from(versionUser)
    .where(eq(versionUser.id, viewerId));
  const forks = db
    .select({
      ids: sql<string>`string_agg(${versionFork.conversationId}, ',' order by ${versionFork.conversationId})`,
    })
    .from(versionFork)
    .where(
      and(
        eq(versionFork.forkedFromConversationId, conversationId),
        listedKind(versionFork),
      ),
    );
  return sql<string>`md5(concat_ws('|',
    coalesce((${participant}), ''),
    coalesce((${autoArchiveDefault})::text, ''),
    coalesce((${forks}), ''),
    (${slackAttachmentsVersionQuery(db, conversationId)})
  ))`;
}

const versionSpaceThread = alias(juniorThreads, "version_space_conversation");
const versionSpaceRoot = alias(juniorThreads, "version_space_root");

function rootSpaceVersion(db: JuniorDatabase, conversationId: SQLWrapper) {
  const space = db
    .select({
      state: sql<string>`md5(concat_ws(':', ${versionSpaceRoot.spaceId}, ${versionSpaceRoot.title}))`,
    })
    .from(versionSpaceThread)
    .innerJoin(
      versionSpaceRoot,
      eq(
        versionSpaceRoot.conversationId,
        sql`coalesce(${versionSpaceThread.rootConversationId}, ${versionSpaceThread.conversationId})`,
      ),
    )
    .where(eq(versionSpaceThread.conversationId, conversationId));
  return sql<string>`coalesce((${space}), '')`;
}

export function threadVersionsQuery(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  viewerId: string | undefined,
) {
  const subtree = subtreeDetailVersions(db, conversationIds);
  const rowConversationId = sql`${sql.identifier(SUBTREE)}.${sql.identifier("conversation_id")}`;
  const viewerState = viewerId
    ? viewerStateVersion(db, rowConversationId, viewerId)
    : sql`null`;
  return db
    .select({
      conversationId: subtree.conversationId,
      memberIds: subtree.memberIds,
      version:
        sql<string>`concat_ws(':', ${subtree.conversations}, ${subtree.version}, ${rootSpaceVersion(db, rowConversationId)}, ${viewerState})`.as(
          "version",
        ),
    })
    .from(subtree);
}

async function readDetailStateRow(
  db: JuniorDatabase,
  conversationId: string,
  viewer?: User,
) {
  const rootConversationId = sql<string>`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`;
  const forkIds = db
    .select({ conversationId: fork.conversationId })
    .from(fork)
    .where(
      and(eq(fork.forkedFromConversationId, conversationId), listedKind(fork)),
    )
    .orderBy(asc(fork.createdAt))
    .limit(50);
  const viewerParticipant = viewer
    ? and(
        eq(juniorThreadParticipants.userId, viewer.id),
        eq(juniorThreadParticipants.rootConversationId, rootConversationId),
      )
    : sql`false`;
  const token = threadVersionsQuery(db, [conversationId], viewer?.id).as(
    "detail_token",
  );
  const [row] = await db
    .select({
      ...threadRecordColumns(),
      agentTreeRootLabel: sql<
        string | null
      >`case when ${juniorThreads.parentConversationId} is null then null else (${agentTreeRootLabel(db, rootConversationId)}) end`,
      attachmentsVersion: sql<string>`(${slackAttachmentsVersionQuery(db, conversationId)})`,
      autoArchive: juniorThreadParticipants.autoArchive,
      autoArchiveDefault: detailViewer.autoArchiveDefault,
      forkIds: sql<string[]>`array${forkIds}`,
      forkSourceId: forkSource.conversationId,
      forkSourceTitle: forkSource.title,
      lastReadSeq: viewer
        ? sql<
            number | null
          >`(${threadReadPositionQuery(db, viewer, conversationId)})`
        : sql<null>`null`,
      pinnedAt: juniorThreadParticipants.pinnedAt,
      pinPosition: juniorThreadParticipants.pinPosition,
      rootConversationId,
      spaceId: spaceRoot.spaceId,
      spaceName: spaceRoot.title,
      leftAt: juniorThreadParticipants.leftAt,
      subtreeMemberIds: token.memberIds,
      version: token.version,
    })
    .from(juniorThreads)
    .leftJoin(juniorDestinations, threadRecordJoins.location)
    .leftJoin(juniorIdentities, threadRecordJoins.identity)
    .leftJoin(juniorUsers, threadRecordJoins.user)
    .leftJoin(
      forkSource,
      eq(forkSource.conversationId, juniorThreads.forkedFromConversationId),
    )
    .leftJoin(spaceRoot, eq(spaceRoot.conversationId, rootConversationId))
    .leftJoin(juniorThreadParticipants, viewerParticipant)
    .leftJoin(
      detailViewer,
      viewer ? eq(detailViewer.id, viewer.id) : sql`false`,
    )
    .leftJoin(token, sql`true`)
    .where(eq(juniorThreads.conversationId, conversationId));
  return row;
}

export type ThreadDetailState = {
  access?: ThreadAccess | undefined;
  autoArchive?: boolean;
  forks: Awaited<ReturnType<typeof readThreadForks>>;
  readPosition?: ThreadReadPosition;
  space: SpaceRef | null;
  joined?: boolean;
  transcriptVersion: string;
  viewerMarks?: ThreadViewerMarks;
};

async function readDetailState(
  db: JuniorDatabase,
  conversationId: string,
  viewer: User | undefined,
  readAccess: ThreadAccessReader,
): Promise<
  DetailStateRead & {
    agentTreeRootLabel: string | undefined;
    version: string | undefined;
  }
> {
  const rowRead = readDetailStateRow(db, conversationId, viewer);
  const [accessById, row, forks] = await Promise.all([
    readAccess([conversationId]),
    rowRead,
    rowRead.then((stored) =>
      readThreadForks(
        conversationId,
        {
          forkIds: stored?.forkIds ?? [],
          ...(stored?.forkSourceId
            ? {
                forkedFrom: {
                  conversationId: stored.forkSourceId,
                  title: stored.forkSourceTitle,
                },
              }
            : undefined),
          forkable: stored ? isForkable(stored.conversation) : false,
        },
        readAccess,
      ),
    ),
  ]);
  const access = accessById.get(conversationId);
  const transcriptVersion = createHash("sha256")
    .update(
      JSON.stringify({
        attachments: row?.attachmentsVersion ?? "",
        canViewPrivateContent: access?.canViewPrivateContent ?? false,
        junior: JUNIOR_VERSION,
      }),
    )
    .digest("base64url");
  const viewerMarks = row ? viewerMarksFromParticipant(row) : undefined;
  return {
    agentTreeRootLabel: row?.agentTreeRootLabel ?? undefined,
    record: row ? threadRecordFromRow(row) : undefined,
    state: {
      access,
      ...(viewer
        ? { autoArchive: row?.autoArchive ?? row?.autoArchiveDefault ?? false }
        : undefined),
      forks,
      ...(row?.lastReadSeq != null
        ? { readPosition: { lastReadSeq: row.lastReadSeq } }
        : undefined),
      space:
        row?.spaceId && row.spaceName && access?.canViewPrivateContent
          ? { id: row.spaceId, name: row.spaceName }
          : null,
      ...(viewer ? { joined: !row?.leftAt } : undefined),
      transcriptVersion,
      ...(viewerMarks ? { viewerMarks } : undefined),
    },
    subtree: row?.subtreeMemberIds
      ? { conversationId, memberIds: row.subtreeMemberIds }
      : undefined,
    version: row?.version ?? undefined,
  };
}

export type DetailStateRead = {
  record: ThreadRecord | undefined;
  state: ThreadDetailState;
  subtree: ThreadSubtreeMembers | undefined;
};

export async function readThreadDetailState(
  db: JuniorDatabase,
  conversationId: string,
  viewer: User | undefined,
  readAccess: ThreadAccessReader,
): Promise<DetailStateRead> {
  const { record, state, subtree } = await readDetailState(
    db,
    conversationId,
    viewer,
    readAccess,
  );
  return { record, state, subtree };
}

export async function readThreadDetailEtag(
  db: JuniorDatabase,
  conversationId: string,
  options: {
    limit?: number | undefined;
    readAccess: ThreadAccessReader;
    viewer?: User;
  },
): Promise<
  | (DetailStateRead & {
      etag: string;
      version: string;
    })
  | undefined
> {
  const { agentTreeRootLabel, record, state, subtree, version } =
    await readDetailState(
      db,
      conversationId,
      options.viewer,
      options.readAccess,
    );
  if (!version) return undefined;
  const basis = JSON.stringify({
    access: state.access ?? null,
    agentTree: agentTreeRootLabel ?? null,
    autoArchive: state.autoArchive ?? null,
    forks: state.forks,
    joined: state.joined ?? null,
    junior: JUNIOR_VERSION,
    limit: options.limit ?? null,
    space: state.space,
    version,
    viewerMarks: state.viewerMarks ?? null,
  });
  return {
    etag: createHash("sha256").update(basis).digest("hex"),
    record,
    state,
    subtree,
    version,
  };
}
