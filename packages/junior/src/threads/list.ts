import type { User } from "@sentry/junior-plugin-api";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  not,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { listedThread } from "@/threads/sql/listed";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";
import { isSpaceRoot } from "@/spaces/tree-space";
import { isSpaceRootThread } from "@/threads/kind-behavior";
import {
  juniorThreadAnnotations,
  juniorThreadParticipants,
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorInboxItems,
  juniorUsers,
} from "@/db/schema";
import { inboxItemNeedsInput } from "@/inbox/access";
import { inboxItemOwnedByThread } from "@/inbox/owner";
import { resolveSlackTeamDomains } from "@/chat/slack/team-domain";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import { threadSummaryFromStoredThread } from "./summary";
import { threadAccessFromRows, readThreadAccessRows } from "./access";
import { threadPinnedForUser, readMemberParticipants } from "./membership";
import {
  threadFromRecordRow,
  threadRecordColumns,
  threadRecordJoins,
} from "./record";
import {
  threadExecutionStatusSql,
  threadIsActiveSql,
} from "@/threads/sql/status";
import { nestFeedThreads, readFeedThreadRecords } from "./threads";
import {
  THREAD_FEED_WAITING_LIMIT,
  type ThreadFeed,
  type ThreadFeedInclude,
} from "./schema/feed";
import { childAgentTotalsReport, readThreadTreeMetricsFromSql } from "./usage";
import { readThreadAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { listThreadAnnotationsById } from "@/chat/plugins/annotations";
import { readLiveAnnotationsById } from "@/api/objects/live-annotations";
import { listThreadSidebarAnnotations } from "@/chat/plugins/thread-sidebar";
import { listThreadWork } from "@/chat/plugins/unfinished-work";
import { readThreadTrees } from "@/threads/sql/thread-tree";
import { lastMessageAtSql } from "@/threads/sql/last-message";
import { isThreadPriority } from "./priority";
import { readSpaceRefs } from "@/spaces/threads";
import { readLastUserMessageAtByThread } from "./user-message-activity";
import {
  latestMessageSeqQuery,
  readThreadActivityPreviews,
} from "./activity-preview";
import { threadSearchVector } from "@/threads/metadata/store";
import { annotationUrls, feedLinksSql, pickFeedLinks } from "./feed-links";
import {
  annotationMatches,
  resolveAnnotationFilter,
  treeHasMatchingAnnotation,
} from "@/threads/sql/annotation-filter";
import type { InboxItemSubject } from "@/inbox/subjects";
import { feedMediaSql } from "./feed-media";
import { readFirstHumanMessageTexts } from "./first-message";
import { readThreadTreeStates, rollUpNeedsPerson } from "./tree-state";
import { attachActivityPreviewMentions } from "./mentions";
import { threadSlackTenantId } from "@/threads/sql/event-actor";
import { readThreadParticipants } from "./participants";
import {
  decodeThreadFeedCursor,
  encodeThreadFeedCursor,
  type ThreadFeedCursor,
} from "./feed-cursor";
import { isPublicThread } from "@/threads/sql/privacy";
import {
  threadCodeRepositoryFilter,
  threadFeedMembershipFilter,
  threadSpaceFilter,
  type ThreadFeedMembership,
  feedMember,
} from "./feed-filters";

const THREAD_FEED_LIMIT = 50;

/**
 * Match the feed rows that join the first page from outside it: their
 * roll-up asks for a person, and they had activity in the last week.
 */
function recentNeedsPerson(db: JuniorDatabase): SQL | undefined {
  return and(
    rollUpNeedsPerson(db, juniorThreads.conversationId),
    // A row idle for a week no longer joins the first page, which bounds
    // this read to recent activity.
    sql<boolean>`${juniorThreads.lastActivityAt} > now() - interval '7 days'`,
  );
}

async function threadRows(
  db: JuniorDatabase,
  {
    codeRepository,
    conversationIds,
    cursor,
    filter,
    include = [],
    includePrivateMatches = false,
    limit,
    pinnedForUserId,
    query,
    querySubjects = [],
    space,
    status,
    needsPerson = false,
  }: {
    codeRepository?: { id: string; viewerUserId?: string };
    /** Read only these root conversations. */
    conversationIds?: string[];
    /** Read only rows after this feed position. */
    cursor?: ThreadFeedCursor;
    filter: ThreadFeedMembership | undefined;
    /** Extra row content to read in the same statement. */
    include?: readonly ThreadFeedInclude[];
    includePrivateMatches?: boolean;
    limit?: number;
    /** Read only the rows that this user pinned (`true`) or did not pin. */
    pinnedForUserId?: { pinned: boolean; userId: string };
    query?: string | undefined;
    /** Objects that `query` names, such as a pull request by its reference. */
    querySubjects?: readonly InboxItemSubject[];
    /** Read only the roots of this Space, in place of membership. */
    space?: { id: string; viewerUserId?: string };
    status: "active" | "archived" | "all";
    /** Read only the recent roots whose roll-up asks for a person. */
    needsPerson?: boolean;
  },
) {
  // The rows of this feed, before the search.
  const feedRows = and(
    // A Space's feed, its Threads panel, lists the root's children. Every
    // other feed lists roots that are not a Space's root. A search by
    // membership also finds the root of each Space that the person is a
    // member of. A repository's search has no membership, and its code
    // changes resolve to their root, so it leaves Space roots out.
    space
      ? threadSpaceFilter(space.id, status, space.viewerUserId)
      : and(
          query && filter
            ? or(listedThread(), isSpaceRoot(juniorThreads))
            : listedThread(),
          threadFeedMembershipFilter(status, filter),
        ),
    conversationIds
      ? inArray(juniorThreads.conversationId, conversationIds)
      : undefined,
    needsPerson ? recentNeedsPerson(db) : undefined,
    pinnedForUserId
      ? pinnedForUserId.pinned
        ? threadPinnedForUser(pinnedForUserId.userId)
        : not(threadPinnedForUser(pinnedForUserId.userId))
      : undefined,
    // Match the sort below: newer activity first, then the smaller id.
    cursor
      ? sql<boolean>`(${juniorThreads.lastActivityAt} < ${cursor.at}::timestamptz or (${juniorThreads.lastActivityAt} = ${cursor.at}::timestamptz and ${juniorThreads.conversationId} > ${cursor.conversationId}))`
      : undefined,
    codeRepository
      ? threadCodeRepositoryFilter(
          codeRepository.id,
          codeRepository.viewerUserId,
        )
      : undefined,
  );
  const rows = db
    .select({
      ...threadRecordColumns(),
      // Keep microseconds so the next page starts exactly after this row.
      activityCursor: sql<string>`to_char(${juniorThreads.lastActivityAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      // A row with no stored time yet, from before the column, reads it
      // from its events. `coalesce` skips that read for every other row.
      lastMessageAt:
        sql<Date | null>`coalesce(${juniorThreads.lastMessageAt}, ${lastMessageAtSql(db)})`.mapWith(
          juniorThreads.lastMessageAt,
        ),
      links: include.includes("links") ? feedLinksSql(db) : sql<null>`null`,
      media: include.includes("media") ? feedMediaSql(db) : sql<null>`null`,
    })
    .from(juniorThreads)
    .leftJoin(juniorDestinations, threadRecordJoins.location)
    .leftJoin(juniorIdentities, threadRecordJoins.identity)
    .leftJoin(juniorUsers, threadRecordJoins.user)
    .where(
      and(
        feedRows,
        query
          ? searchMatch(db, feedRows, {
              includePrivate: includePrivateMatches,
              query,
              spaceFeed: space !== undefined,
              subjects: querySubjects,
            })
          : undefined,
      ),
    )
    .orderBy(
      desc(juniorThreads.lastActivityAt),
      asc(juniorThreads.conversationId),
    )
    .$dynamic();
  return limit === undefined ? rows : rows.limit(limit);
}

/**
 * Match the feed rows that a search finds: by a part of the title, by an
 * Annotation of the tree, or by the words of the title or summary.
 */
function searchMatch(
  db: JuniorDatabase,
  feedRows: SQL | undefined,
  {
    includePrivate,
    query,
    spaceFeed,
    subjects,
  }: {
    includePrivate: boolean;
    query: string;
    spaceFeed: boolean;
    subjects: readonly InboxItemSubject[];
  },
): SQL {
  // The word match is its own set, read once from
  // `junior_conversations_search_idx`. In an `or` with the other checks,
  // Postgres computes the text vector of each feed row. The other checks
  // stay on the feed rows, so they read only this feed's rows. Each select
  // reads its own `junior_conversations` rows, so `feedRows` applies there.
  const checkedRows = db
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        feedRows,
        or(
          sql<boolean>`strpos(lower(coalesce(${juniorThreads.title}, '')), ${query}) > 0`,
          annotationMatch(db, { includePrivate, query, spaceFeed, subjects }),
        ),
      ),
    );
  const wordRows = db
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        includePrivate ? undefined : isPublicThread(juniorThreads),
        sql<boolean>`${threadSearchVector} @@ websearch_to_tsquery('english', ${query})`,
      ),
    );
  return inArray(juniorThreads.conversationId, checkedRows.unionAll(wordRows));
}

/**
 * Match a feed row whose tree has an Annotation with the text in its key or
 * title, such as `getsentry/roach#12`, with the text as its link, or of an
 * object that the text names. The feed shows the annotations of the whole
 * tree, so search reads the same rows. Private annotations match only where
 * the feed shows them.
 */
function annotationMatch(
  db: JuniorDatabase,
  {
    includePrivate,
    query,
    spaceFeed,
    subjects,
  }: {
    includePrivate: boolean;
    query: string;
    /** Rows are a Lead's children, not roots. */
    spaceFeed: boolean;
    subjects: readonly InboxItemSubject[];
  },
) {
  // The link matches only whole, so a word of every link, such as `pull`,
  // does not match each Conversation.
  const text = sql`lower(concat_ws(' ', ${juniorThreadAnnotations.key}, ${juniorThreadAnnotations.title}))`;
  const matches = or(
    sql<boolean>`strpos(${text}, ${query}) > 0`,
    sql<boolean>`lower(${juniorThreadAnnotations.url}) = ${query}`,
    subjects.length > 0
      ? annotationMatches({ references: [], subjects })
      : undefined,
  )!;
  return and(
    includePrivate ? undefined : isPublicThread(juniorThreads),
    // Each Conversation of a tree stores its root, so a root row reads its
    // tree through the root index. A Lead's child is not the root of its
    // tree, so its row walks up from each match.
    spaceFeed
      ? sql<boolean>`${juniorThreads.conversationId} IN ${threadAncestorsOrSelf(
          sql`${db
            .select({
              conversationId: juniorThreadAnnotations.conversationId,
            })
            .from(juniorThreadAnnotations)
            .where(matches)}`,
        )}`
      : treeHasMatchingAnnotation(juniorThreads.conversationId, matches),
  );
}

/**
 * Feed rows show last activity only as an age in whole minutes. A running
 * row shows its running state in place of the age, so it shows no activity.
 * Every status but `idle` and `failed` shows as running, as in
 * `statusFromConversation`.
 */
function shownActivityMinute(
  executionStatus: SQLWrapper,
  lastActivityAt: SQLWrapper,
) {
  return sql`case
    when ${executionStatus} in ('idle', 'failed')
    then date_trunc('minute', ${lastActivityAt})
  end`;
}

const feedTree = alias(juniorThreads, "feed_tree");
const feedAnnotated = alias(juniorThreads, "feed_annotated");

/**
 * Return a query for a token that changes when the viewer's default feed
 * page can change. It reads only the newest page and stored watermarks, so a
 * poll reads no Events. A Watch that expires on its own moves nothing, so its
 * row shows `watching` until the next read.
 */
export function threadFeedVersionQuery(db: JuniorDatabase, userId: string) {
  const pin = juniorThreadParticipants;
  const conversationId = juniorThreads.conversationId;
  // The open Inbox items that a running Conversation added. A take or a
  // reassign writes `updated_at`, and it changes whom the item waits on.
  const ownedItemsVersion = (conversation: AnyPgColumn) =>
    sql`(select concat(count(*), '/', max(${juniorInboxItems.updatedAt})) from ${juniorInboxItems} where ${and(
      inboxItemOwnedByThread(conversation),
      inboxItemNeedsInput(),
    )})`;
  const rowState = (row: typeof juniorThreads) =>
    sql`case
      when ${threadIsActiveSql(row)}
      then concat('active:', ${row.status}, ':', ${ownedItemsVersion(row.conversationId)})
      else ${row.detailVersion}::text
    end`;
  // The tree's members, and the state of each one but the root, which its row
  // holds. A running Thread hides its version, but a Turn can set its title and
  // status, and an archive hides it, so the tree holds all three. A Space
  // root's child row reads the root's whole tree: that moves the token for
  // other Space work too, but never misses its own.
  const feedRowTreeRoot = sql`coalesce(${juniorThreads.rootConversationId}, ${conversationId})`;
  const child = sql`${feedTree.conversationId} <> ${conversationId}`;
  const active = threadIsActiveSql(feedTree);
  const tree = db
    .select({
      version: sql<string>`concat_ws(':',
        count(*),
        sum(${feedTree.detailVersion}) filter (where ${child} and not ${active}),
        count(*) filter (where ${child} and ${active}),
        md5(string_agg(${ownedItemsVersion(feedTree.conversationId)}, ',' order by ${feedTree.conversationId}) filter (
          where ${child} and ${active}
        )),
        count(*) filter (where ${child} and ${active} and ${feedTree.archivedAt} is not null),
        md5(string_agg(${feedTree.title}, ',' order by ${feedTree.conversationId}) filter (
          where ${child} and ${active} and ${feedTree.kind} = 'thread'
        )),
        md5(string_agg(${feedTree.status}, ',' order by ${feedTree.conversationId}) filter (
          where ${child} and ${active}
        ))
      )`,
    })
    .from(feedTree)
    .where(
      or(
        eq(feedTree.conversationId, conversationId),
        eq(feedTree.rootConversationId, feedRowTreeRoot),
      ),
    );
  const annotations = db
    .select({
      version: sql<string>`concat_ws(':', count(*), max(${juniorThreadAnnotations.updatedAt}))`,
    })
    .from(juniorThreadAnnotations)
    .innerJoin(
      feedAnnotated,
      eq(feedAnnotated.conversationId, juniorThreadAnnotations.conversationId),
    )
    .where(eq(feedAnnotated.rootConversationId, feedRowTreeRoot));
  // Postgres runs the lookups below after the LIMIT, so once for each row
  // on the page.
  const page = db
    .select({
      conversationId,
      channelName: juniorThreads.channelName,
      lastActivityAt: juniorThreads.lastActivityAt,
      pinnedAt: pin.pinnedAt,
      pinPosition: pin.pinPosition,
      state: rowState(juniorThreads).as("state"),
      title: juniorThreads.title,
      activity: shownActivityMinute(
        threadExecutionStatusSql(juniorThreads),
        juniorThreads.lastActivityAt,
      ).as("activity"),
      assistantSeq:
        sql<number>`(${latestMessageSeqQuery(db, "assistant", conversationId)})`.as(
          "assistant_seq",
        ),
      userSeq:
        sql<number>`(${latestMessageSeqQuery(db, "user", conversationId)})`.as(
          "user_seq",
        ),
      threads: sql<string>`(${tree})`.as("threads"),
      annotations: sql<string>`(${annotations})`.as("annotations"),
    })
    .from(juniorThreads)
    .leftJoin(
      pin,
      and(eq(pin.rootConversationId, conversationId), eq(pin.userId, userId)),
    )
    .where(
      and(
        listedThread(),
        threadFeedMembershipFilter("active", { kind: "viewer", userId }),
      ),
    )
    // The feed's order. The joined pin replaces its per-row pin lookup, which
    // makes the plan cost high enough to start JIT compilation.
    .orderBy(
      desc(isNotNull(pin.pinnedAt)),
      desc(juniorThreads.lastActivityAt),
      asc(conversationId),
    )
    .limit(THREAD_FEED_LIMIT)
    .as("feed_page");
  // The rows that join the first page from outside it. A child's status
  // moves no root's activity, so the page above can miss them.
  const needsPerson = db
    .select({
      ids: sql<string>`string_agg(${conversationId}, ',' order by ${conversationId})`,
    })
    .from(juniorThreads)
    .where(
      and(
        listedThread(),
        threadFeedMembershipFilter("active", { kind: "viewer", userId }),
        recentNeedsPerson(db),
      ),
    );
  const byRow = (...values: SQLWrapper[]) =>
    sql`string_agg(concat_ws('@', ${page.conversationId}, ${sql.join(values, sql`, `)}), ',' order by ${page.conversationId})`;
  // The feed-row inputs of the token, by name. Order holds the page's ids in
  // feed order. Each other input holds its values by id, so a reorder moves
  // only order.
  const inputs = {
    order: sql`string_agg(${page.conversationId}, ',' order by ${page.pinnedAt} is not null desc, ${page.lastActivityAt} desc, ${page.conversationId})`,
    pin: byRow(page.pinnedAt, page.pinPosition),
    title: byRow(page.title, page.channelName),
    status: byRow(page.state),
    activity: byRow(page.activity),
    messages: byRow(page.assistantSeq, page.userSeq),
    threads: byRow(page.threads),
    annotations: byRow(page.annotations),
    needsPerson: sql`(${needsPerson})`,
  };
  return db
    .select({
      version: sql<string>`concat_ws(' ', ${sql.join(
        Object.entries(inputs).map(
          ([name, input]) =>
            sql`${`${name}:`}::text || left(md5(coalesce(${input}, '')), 8)`,
        ),
        sql`, `,
      )})`,
    })
    .from(page);
}

/** Prefer the authenticated viewer; fall back to actor email membership. */
function threadFeedFilter(options: {
  actorEmail?: string;
  viewer?: User;
}): ThreadFeedMembership | undefined {
  if (options.viewer) {
    return {
      kind: "viewer",
      userId: options.viewer.id,
    };
  }
  if (options.actorEmail) {
    return {
      kind: "actorEmail",
      email: options.actorEmail,
    };
  }
  return undefined;
}

/**
 * Build a bounded feed of roots that the viewer, or else `actorEmail`,
 * started or takes part in. `codeRepositoryId` replaces that with every root
 * linked to the repository: private roots show only to members, and a
 * person's archive hides nothing. A row with new activity moves to an
 * earlier page, so clients remove repeats when they join pages.
 */
export async function readThreadFeedFromSql(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
  >,
  options: {
    actorEmail?: string;
    codeRepositoryId?: string;
    /** `nextCursor` of the previous page. */
    cursor?: string | undefined;
    /** Extra row content that costs a query. */
    include?: readonly ThreadFeedInclude[];
    limit?: number;
    /** Receives how many waiting rows from outside the page were added. */
    onWaitingRows?: (count: number) => void;
    q?: string | undefined;
    spaceId?: string | undefined;
    status?: "active" | "archived";
    viewer?: User;
  } = {},
): Promise<ThreadFeed> {
  const nowMs = Date.now();
  const db = app.sql.db();
  const filter =
    options.codeRepositoryId || options.spaceId
      ? undefined
      : threadFeedFilter(options);
  const query = options.q?.trim().toLowerCase() || undefined;
  // A reference or a link also finds its object by its subject, such as a
  // pull request after a rename of its repository.
  const querySubjects = query
    ? (await resolveAnnotationFilter(db, query, app.plugins)).subjects
    : [];
  const status: "active" | "archived" | "all" =
    query || options.codeRepositoryId ? "all" : (options.status ?? "active");
  const cursor = options.cursor
    ? decodeThreadFeedCursor(options.cursor)
    : undefined;
  const limit = options.limit ?? THREAD_FEED_LIMIT;
  // The viewer's active feed shows every pin on the first page, before the
  // pages by activity. Pins are not paged, so the cursor stays a plain
  // activity position.
  const pinsFirst = filter?.kind === "viewer" && status === "active";
  const include = options.include ?? [];
  const feedQuery = {
    ...(options.codeRepositoryId
      ? {
          codeRepository: {
            id: options.codeRepositoryId,
            ...(options.viewer
              ? { viewerUserId: options.viewer.id }
              : undefined),
          },
        }
      : undefined),
    ...(options.spaceId
      ? {
          space: {
            id: options.spaceId,
            ...(options.viewer
              ? { viewerUserId: options.viewer.id }
              : undefined),
          },
        }
      : undefined),
    filter,
    include,
    includePrivateMatches: filter?.kind === "viewer",
    query,
    querySubjects,
    status,
  };
  const firstPage = pinsFirst && !cursor;
  const [pinnedRows, pageRows, waitingRows] = await Promise.all([
    firstPage
      ? threadRows(db, {
          ...feedQuery,
          pinnedForUserId: { pinned: true, userId: filter.userId },
        })
      : [],
    threadRows(db, {
      ...feedQuery,
      ...(cursor ? { cursor } : undefined),
      // One more row than the page tells if another page follows.
      limit: limit + 1,
      ...(pinsFirst
        ? { pinnedForUserId: { pinned: false, userId: filter.userId } }
        : undefined),
    }),
    // Needs you shows every row whose status asks for a person, so the
    // first page also holds the ones that fall outside it.
    firstPage
      ? threadRows(db, {
          filter,
          include,
          includePrivateMatches: true,
          // Pins already show. The waiting rows inside the page sort first,
          // so this reads past them to one more row than the cap.
          limit: limit + THREAD_FEED_WAITING_LIMIT + 1,
          pinnedForUserId: { pinned: false, userId: filter.userId },
          status: "active",
          needsPerson: true,
        })
      : [],
  ]);
  const page = pageRows.slice(0, limit);
  const lastRow = pageRows.length > limit ? page.at(-1) : undefined;
  const rows = [...pinnedRows, ...page];
  let waitingRowsTruncated = false;
  if (firstPage) {
    const loaded = new Set(rows.map((row) => row.conversation.conversationId));
    const outsidePage = waitingRows.filter(
      (row) => !loaded.has(row.conversation.conversationId),
    );
    waitingRowsTruncated = outsidePage.length > THREAD_FEED_WAITING_LIMIT;
    const waiting = outsidePage.slice(0, THREAD_FEED_WAITING_LIMIT);
    options.onWaitingRows?.(waiting.length);
    rows.push(...waiting);
  }
  const conversations = rows.map((row) => threadFromRecordRow(row));
  const conversationIds = conversations.map(
    (conversation) => conversation.conversationId,
  );
  // A Space's Thread is a feed row whose root is the Space's root.
  const rootConversationIds = [
    ...new Set(
      conversations.map(
        (conversation) =>
          conversation.rootConversationId ?? conversation.conversationId,
      ),
    ),
  ];
  // Every child of these roots, read once for work owners and Threads.
  const conversationTrees = readThreadTrees(db, conversationIds);
  const [
    accessRows,
    tree,
    participantsByRoot,
    annotationsByConversation,
    auxiliaryCostsByRoot,
    metricsByRoot,
    participantsByConversation,
    teamDomainByTeamId,
    {
      work: conversationWork,
      lastUserMessageAt: lastUserMessageAtByConversation,
    },
    activityPreviewByConversation,
    automationTitleByConversation,
    firstHumanMessageTextByConversation,
    treeStateByConversation,
    threadRecords,
    spaceRefs,
  ] = await Promise.all([
    readThreadAccessRows(db, conversationIds),
    conversationTrees,
    // The viewer's rows on the feed rows' roots give both access and pin
    // marks. Without a viewer, an actor email feed reads only its pin marks.
    readMemberParticipants(
      db,
      rootConversationIds,
      options.viewer
        ? { userId: options.viewer.id }
        : filter
          ? feedMember(filter)
          : undefined,
    ),
    listThreadAnnotationsById(db, conversationIds),
    readThreadAuxiliaryCostsFromSql(app, db, conversationIds),
    readThreadTreeMetricsFromSql(db, conversationIds),
    readThreadParticipants(db, conversationIds),
    resolveSlackTeamDomains(
      app,
      conversations.flatMap((conversation) =>
        conversation.location?.provider === "slack"
          ? [conversation.location.teamId]
          : [],
      ),
    ),
    conversationTrees
      .then((tree) => listThreadWork(app, conversationIds, tree))
      .then(async (work) => ({
        work,
        // Priority uses this time only for finished assigned work. Skip the
        // message scan for every other Conversation.
        lastUserMessageAt: await readLastUserMessageAtByThread(
          db,
          work.assignedIds.filter(
            (conversationId) => work.finishedAtById[conversationId],
          ),
        ),
      })),
    readThreadActivityPreviews(db, conversationIds),
    readAutomationTitlesByThreadId(app, conversations),
    readFirstHumanMessageTexts(db, conversations),
    readThreadTreeStates(app, db, conversationIds),
    // A Thread shows only while its root is not archived.
    readFeedThreadRecords(
      app,
      db,
      conversations
        .filter(
          (conversation) =>
            conversation.archivedAtMs === undefined &&
            // A Space's root shows as its Space, whose page lists them.
            !isSpaceRootThread(conversation),
        )
        .map(({ conversationId }) => conversationId),
    ),
    readSpaceRefs(
      db,
      conversations.flatMap(({ spaceId }) => (spaceId ? [spaceId] : [])),
    ),
  ]);
  const accessByConversation = threadAccessFromRows(
    accessRows,
    options.viewer ? new Set(participantsByRoot.keys()) : new Set(),
  );
  const tenantByConversation = new Map(
    rows.flatMap((row) => {
      const tenantId = threadSlackTenantId({
        provider: row.location?.provider,
        providerTenantId: row.location?.providerTenantId,
        sessionSource: row.conversation.sessionSource,
      });
      return tenantId ? [[row.conversation.conversationId, tenantId]] : [];
    }),
  );
  const visibleAnnotationsByConversation = new Map(
    conversationIds.map((conversationId) => [
      conversationId,
      accessByConversation.get(conversationId)?.canViewPrivateContent
        ? (annotationsByConversation.get(conversationId) ?? [])
        : [],
    ]),
  );
  const [visibleActivityPreviews, sidebarAnnotationsByConversation] =
    await Promise.all([
      attachActivityPreviewMentions(
        app,
        app.sql,
        new Map(
          [...activityPreviewByConversation].filter(
            ([conversationId]) =>
              accessByConversation.get(conversationId)?.canViewPrivateContent,
          ),
        ),
        tenantByConversation,
      ),
      // The chips show each object as the caches hold it for the viewer.
      readLiveAnnotationsById(
        app,
        options.viewer,
        visibleAnnotationsByConversation,
      ).then((live) =>
        listThreadSidebarAnnotations(app, conversationIds, live),
      ),
    ]);
  const threadsByRoot = nestFeedThreads(
    threadRecords,
    tree,
    accessByConversation,
  );
  const assignedWork = new Set(conversationWork.assignedIds);
  const unfinishedWork = new Set(conversationWork.unfinishedIds);
  return {
    conversations: conversations.map((conversation, index) => {
      const row = rows[index]!;
      const access = accessByConversation.get(conversation.conversationId);
      const metrics = metricsByRoot.get(conversation.conversationId);
      const auxiliaryCosts = auxiliaryCostsByRoot.get(
        conversation.conversationId,
      );
      const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
      const summary = threadSummaryFromStoredThread({
        ...(filter
          ? participantsByRoot.get(conversation.conversationId)
          : undefined),
        status: row.status,
        automationTitle: automationTitleByConversation.get(
          conversation.conversationId,
        ),
        conversation,
        access,
        // Only a reader of a private Space may learn its name.
        space:
          conversation.spaceId && access?.canViewPrivateContent
            ? (spaceRefs.get(conversation.spaceId) ?? null)
            : null,
        auxiliaryCosts: auxiliaryCosts?.total,
        ...(childAgentTotals ? { childAgentTotals } : undefined),
        durationMs: metrics?.durationMs ?? row.conversation.durationMs,
        firstHumanMessageText: firstHumanMessageTextByConversation.get(
          conversation.conversationId,
        ),
        teamDomainByTeamId,
        ...(row.location?.visibility === "public"
          ? { locationId: row.location.id }
          : undefined),
        usage: metrics?.usage ?? row.conversation.usage ?? undefined,
      });
      const work = {
        ...(assignedWork.has(conversation.conversationId)
          ? { assignedWork: true as const }
          : undefined),
        ...(conversationWork.finishedAtById[conversation.conversationId]
          ? {
              finishedWorkAt:
                conversationWork.finishedAtById[conversation.conversationId],
            }
          : undefined),
        ...(unfinishedWork.has(conversation.conversationId)
          ? { unfinishedWork: true as const }
          : undefined),
      };
      const activityPreview = visibleActivityPreviews.get(
        conversation.conversationId,
      );
      const participants = access?.canViewPrivateContent
        ? participantsByConversation.get(conversation.conversationId)
        : undefined;
      const threads = threadsByRoot.get(conversation.conversationId);
      // Files and links are private content.
      const media = access?.canViewPrivateContent ? row.media : null;
      const links =
        access?.canViewPrivateContent && row.links
          ? pickFeedLinks(
              app,
              conversation.conversationId,
              row.links,
              annotationUrls(
                visibleAnnotationsByConversation.get(
                  conversation.conversationId,
                ),
              ),
            )
          : [];
      const lastMessageAt = row.lastMessageAt?.toISOString();
      const treeRead = treeStateByConversation.get(conversation.conversationId);
      return {
        ...summary,
        ...work,
        ...treeRead,
        // The viewer's active feed holds only the roots that they joined.
        ...(pinsFirst ? { joined: true } : undefined),
        ...(lastMessageAt ? { lastMessageAt } : undefined),
        ...(threads ? { threads: threads.threads } : undefined),
        ...(threads?.omittedThreadCount
          ? { omittedThreadCount: threads.omittedThreadCount }
          : undefined),
        ...(participants && participants.length > 0
          ? { participants }
          : undefined),
        ...(activityPreview ? { activityPreview } : undefined),
        ...(media?.length ? { media } : undefined),
        ...(links.length > 0 ? { links } : undefined),
        ...(sidebarAnnotationsByConversation[conversation.conversationId]
          ? {
              sidebarAnnotations:
                sidebarAnnotationsByConversation[conversation.conversationId],
            }
          : undefined),
        isPriority: isThreadPriority(
          {
            lastSeenAt: summary.lastSeenAt,
            lastUserMessageAt: lastUserMessageAtByConversation.get(
              conversation.conversationId,
            ),
            ...work,
          },
          nowMs,
        ),
      };
    }),
    generatedAt: new Date(nowMs).toISOString(),
    ...(lastRow
      ? {
          nextCursor: encodeThreadFeedCursor({
            at: lastRow.activityCursor,
            conversationId: lastRow.conversation.conversationId,
          }),
        }
      : undefined),
    source: "conversation_index",
    ...(waitingRowsTruncated
      ? { waitingRowsTruncated: true as const }
      : undefined),
  };
}

/**
 * Load a bounded feed with an optional viewer-primary linked-user filter.
 *
 * With `viewer` and without `codeRepositoryId`, the feed holds only root
 * Conversations that the viewer started or takes part in, for every `q` and
 * `status`. The `actorEmail` filter and `codeRepositoryId` give no such
 * guarantee, so they are not an authorization boundary.
 */
export async function readThreadFeed(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
  >,
  options: {
    actorEmail?: string;
    codeRepositoryId?: string;
    cursor?: string;
    include?: readonly ThreadFeedInclude[];
    onWaitingRows?: (count: number) => void;
    q?: string | undefined;
    spaceId?: string | undefined;
    status?: "active" | "archived";
    viewer?: User;
  } = {},
): Promise<ThreadFeed> {
  // Not parsed here: each caller's edge validates what it sends. The HTTP
  // route parses the feed in `jsonResponse`, and the MCP SDK checks
  // `structuredContent` against the tool's output schema.
  return readThreadFeedFromSql(app, options);
}
