import type { User } from "@sentry/junior-plugin-api";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { getDb, getSqlExecutor } from "@/chat/db";
import type { JuniorDatabase } from "@/db/db";
import { listedConversation } from "@/chat/conversations/sql/listed";
import { conversationAncestorsOrSelf } from "@/chat/conversations/sql/subtree";
import { spaceLeadIds } from "@/chat/spaces/tree-space";
import { feedRowShowsThreads } from "@/chat/conversations/kind-behavior";
import {
  juniorCodeChanges,
  juniorConversationAnnotations,
  juniorConversationParticipants,
  juniorConversations,
  juniorDestinations,
  juniorIdentities,
  juniorInboxItems,
  juniorUsers,
} from "@/db/schema";
import { inboxItemNeedsInput } from "@/chat/inbox-items/access";
import { inboxItemOwnedByThroughSubject } from "@/chat/inbox-items/owner";
import { resolveSlackTeamDomains } from "@/chat/slack/team-domain";
import { readAutomationTitlesByConversationId } from "@/chat/automations/execution-stats";
import { conversationSummaryFromStoredConversation } from "./projection";
import {
  conversationAccessFromRows,
  readConversationAccessRows,
} from "./access";
import {
  conversationPinnedForUser,
  conversationIsMemberRoot,
  conversationIsNotUnsubscribedRoot,
  type ConversationMember,
  readMemberParticipants,
  rootVisibleToViewer,
} from "./membership";
import {
  conversationFromRecordRow,
  conversationRecordColumns,
  conversationRecordJoins,
} from "./record";
import {
  conversationIsActiveSql,
  conversationTurnFailedSql,
} from "@/chat/conversations/sql/status";
import { nestFeedThreads, readFeedThreadRecords } from "./threads";
import {
  CONVERSATION_FEED_WAITING_LIMIT,
  type ConversationFeed,
  type ConversationFeedInclude,
} from "../schema/conversation-feed";
import {
  childAgentTotalsReport,
  readConversationTreeMetricsFromSql,
} from "./usage";
import { readConversationAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { listConversationAnnotationsById } from "@/chat/plugins/annotations";
import { readLiveAnnotationsById } from "@/api/objects/live-annotations";
import { listConversationSidebarAnnotations } from "@/chat/plugins/conversation-sidebar";
import { listConversationWork } from "@/chat/plugins/unfinished-work";
import { readConversationTrees } from "@/chat/conversations/sql/conversation-tree";
import { waitingConversationIdsQuery } from "@/chat/inbox-items/waiting";
import {
  hasUnexpiredAuthorizationRequest,
  treeAwaitsAuthorization,
} from "@/chat/conversations/sql/authorization-wait";
import { lastMessageAtSql } from "@/chat/conversations/sql/last-message";
import { isConversationPriority } from "./priority";
import { readSpaceRefs } from "@/chat/spaces/conversations";
import { readLastUserMessageAtByConversation } from "./user-message-activity";
import {
  latestMessageSeqQuery,
  readConversationActivityPreviews,
} from "./activity-preview";
import { conversationSearchVector } from "@/chat/conversations/metadata/store";
import { annotationUrls, feedLinksSql, pickFeedLinks } from "./feed-links";
import {
  annotationMatches,
  resolveAnnotationFilter,
} from "@/chat/conversations/sql/annotation-filter";
import type { InboxItemSubject } from "@/chat/inbox-items/subjects";
import { feedMediaSql } from "./feed-media";
import { readFirstHumanMessageTexts } from "./first-message";
import { readConversationTreeStates } from "./tree-state";
import { attachActivityPreviewMentions } from "./mentions";
import { conversationSlackTenantId } from "@/chat/conversations/sql/event-actor";
import { readConversationParticipants } from "./participants";
import {
  decodeConversationFeedCursor,
  encodeConversationFeedCursor,
  type ConversationFeedCursor,
} from "./feed-cursor";
import { isPublicConversation } from "@/chat/conversations/sql/privacy";

const CONVERSATION_FEED_LIMIT = 50;

type ConversationFeedMembership =
  | { kind: "viewer"; userId: string }
  | { kind: "actorEmail"; email: string };

function feedMember(filter: ConversationFeedMembership): ConversationMember {
  return filter.kind === "viewer"
    ? { userId: filter.userId }
    : { email: filter.email };
}

/** Keep the member's roots with the status that the feed lists. */
function conversationFeedStatusFilter(
  status: "active" | "archived" | "all",
  member: ConversationMember,
): SQL | undefined {
  return status === "archived"
    ? isNotNull(juniorConversations.archivedAt)
    : status === "all"
      ? undefined
      : // An unsubscribed person still finds the conversation in archived
        // and search results. Contract: `subscription.ts`.
        and(
          isNull(juniorConversations.archivedAt),
          conversationIsNotUnsubscribedRoot(member),
        );
}

function conversationFeedMembershipFilter(
  status: "active" | "archived" | "all",
  filter: ConversationFeedMembership | undefined,
): SQL | undefined {
  if (!filter) return status === "archived" ? sql`false` : undefined;
  const member = feedMember(filter);
  return and(
    conversationIsMemberRoot(member),
    conversationFeedStatusFilter(status, member),
  );
}

// The viewer's own participant row on each feed row. It holds its root's
// activity, so a viewer's feed reads these rows in feed order from
// `junior_conversation_participants_user_feed_idx` and stops at the page.
const feedParticipant = alias(
  juniorConversationParticipants,
  "feed_participant",
);

/**
 * Keep top-level conversations linked to one code repository. A code change
 * can link a child conversation, so linked ids resolve to their ancestors,
 * and the list keeps the top-level one. Private roots stay visible only to
 * their members.
 */
function conversationCodeRepositoryFilter(
  repositoryId: string,
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    sql<boolean>`${juniorConversations.conversationId} IN ${conversationAncestorsOrSelf(
      sql`SELECT unnest(${juniorCodeChanges.conversationIds})
        FROM ${juniorCodeChanges}
        WHERE ${juniorCodeChanges.repositoryId} = ${repositoryId}`,
    )}`,
    rootVisibleToViewer(viewerUserId),
  );
}

/**
 * Keep the Lead's children in one Space with the status that the viewer may
 * find. A private Space shows its work only to its members.
 */
function conversationSpaceFilter(
  spaceId: string,
  status: "active" | "archived" | "all",
  viewerUserId: string | undefined,
): SQL | undefined {
  return and(
    inArray(juniorConversations.parentConversationId, spaceLeadIds(spaceId)),
    status === "archived"
      ? isNotNull(juniorConversations.archivedAt)
      : status === "active"
        ? isNull(juniorConversations.archivedAt)
        : undefined,
    rootVisibleToViewer(viewerUserId),
  );
}

async function conversationRows(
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
    waitingForUserId,
  }: {
    codeRepository?: { id: string; viewerUserId?: string };
    /** Read only these root conversations. */
    conversationIds?: string[];
    /** Read only rows after this feed position. */
    cursor?: ConversationFeedCursor;
    filter: ConversationFeedMembership | undefined;
    /** Extra row content to read in the same statement. */
    include?: readonly ConversationFeedInclude[];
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
    /** Read only the root conversations that wait on this user. */
    waitingForUserId?: string;
  },
) {
  const viewerUserId =
    !space && filter?.kind === "viewer" ? filter.userId : undefined;
  // Equal to the root's own activity and id. The sort and the cursor read
  // them where the join reads them.
  const activityAt = viewerUserId
    ? feedParticipant.rootLastActivityAt
    : juniorConversations.lastActivityAt;
  const rowId = viewerUserId
    ? feedParticipant.rootConversationId
    : juniorConversations.conversationId;
  const rows = db
    .select({
      ...conversationRecordColumns(),
      // Keep microseconds so the next page starts exactly after this row.
      activityCursor: sql<string>`to_char(${juniorConversations.lastActivityAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      // A row with no stored time yet, from before the column, reads it
      // from its events. `coalesce` skips that read for every other row.
      lastMessageAt:
        sql<Date | null>`coalesce(${juniorConversations.lastMessageAt}, ${lastMessageAtSql(db)})`.mapWith(
          juniorConversations.lastMessageAt,
        ),
      // The feed row read shows the wait, so it needs no query of its own.
      awaitingAuthorization: treeAwaitsAuthorization(
        juniorConversations.conversationId,
      ),
      latestTurnFailed: conversationTurnFailedSql(juniorConversations),
      links: include.includes("links") ? feedLinksSql(db) : sql<null>`null`,
      media: include.includes("media") ? feedMediaSql(db) : sql<null>`null`,
    })
    .from(juniorConversations)
    .leftJoin(juniorDestinations, conversationRecordJoins.location)
    .leftJoin(juniorIdentities, conversationRecordJoins.identity)
    .leftJoin(juniorUsers, conversationRecordJoins.user)
    .$dynamic();
  const joined = viewerUserId
    ? rows.innerJoin(
        feedParticipant,
        and(
          eq(
            feedParticipant.rootConversationId,
            juniorConversations.conversationId,
          ),
          eq(feedParticipant.userId, viewerUserId),
        ),
      )
    : rows;
  const feed = joined
    .where(
      and(
        // A Space's feed, its Threads panel, lists the Lead's children.
        // Every other feed lists roots that are not a Lead. A search by
        // membership also finds the Lead of each Space that the person is a
        // member of. A repository's search has no membership, and its code
        // changes resolve to their Lead, so it leaves Leads out.
        space
          ? conversationSpaceFilter(space.id, status, space.viewerUserId)
          : and(
              query && filter
                ? or(listedConversation(), eq(juniorConversations.kind, "lead"))
                : listedConversation(),
              // The join keeps only the viewer's roots.
              viewerUserId
                ? conversationFeedStatusFilter(status, {
                    userId: viewerUserId,
                  })
                : conversationFeedMembershipFilter(status, filter),
            ),
        conversationIds
          ? inArray(juniorConversations.conversationId, conversationIds)
          : undefined,
        waitingForUserId
          ? inArray(
              juniorConversations.conversationId,
              waitingConversationIdsQuery(db, waitingForUserId),
            )
          : undefined,
        pinnedForUserId
          ? pinnedForUserId.pinned
            ? conversationPinnedForUser(pinnedForUserId.userId)
            : not(conversationPinnedForUser(pinnedForUserId.userId))
          : undefined,
        // Match the sort below: newer activity first, then the smaller id.
        cursor
          ? sql<boolean>`(${activityAt} < ${cursor.at}::timestamptz or (${activityAt} = ${cursor.at}::timestamptz and ${rowId} > ${cursor.conversationId}))`
          : undefined,
        codeRepository
          ? conversationCodeRepositoryFilter(
              codeRepository.id,
              codeRepository.viewerUserId,
            )
          : undefined,
        query
          ? or(
              sql<boolean>`strpos(lower(coalesce(${juniorConversations.title}, '')), ${query}) > 0`,
              and(
                includePrivateMatches
                  ? undefined
                  : isPublicConversation(juniorConversations),
                sql<boolean>`${conversationSearchVector} @@ websearch_to_tsquery('english', ${query})`,
              ),
              annotationMatch(db, {
                includePrivate: includePrivateMatches,
                query,
                subjects: querySubjects,
              }),
            )
          : undefined,
      ),
    )
    .orderBy(desc(activityAt), asc(rowId));
  return limit === undefined ? feed : feed.limit(limit);
}

/**
 * Match a top-level Conversation whose tree has an Annotation with the text
 * in its key or title, such as `getsentry/roach#12`, with the text as its
 * link, or of an object that the text names. The feed shows the annotations
 * of the whole tree, so search reads the same rows. Private annotations
 * match only where the feed shows them.
 */
function annotationMatch(
  db: JuniorDatabase,
  {
    includePrivate,
    query,
    subjects,
  }: {
    includePrivate: boolean;
    query: string;
    subjects: readonly InboxItemSubject[];
  },
) {
  // The link matches only whole, so a word of every link, such as `pull`,
  // does not match each Conversation.
  const text = sql`lower(concat_ws(' ', ${juniorConversationAnnotations.key}, ${juniorConversationAnnotations.title}))`;
  return and(
    includePrivate ? undefined : isPublicConversation(juniorConversations),
    sql<boolean>`${juniorConversations.conversationId} IN ${conversationAncestorsOrSelf(
      sql`${db
        .select({
          conversationId: juniorConversationAnnotations.conversationId,
        })
        .from(juniorConversationAnnotations)
        .where(
          or(
            sql<boolean>`strpos(${text}, ${query}) > 0`,
            sql<boolean>`lower(${juniorConversationAnnotations.url}) = ${query}`,
            subjects.length > 0
              ? annotationMatches({ references: [], subjects })
              : undefined,
          ),
        )}`,
    )}`,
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

const feedTree = alias(juniorConversations, "feed_tree");
const feedAnnotated = alias(juniorConversations, "feed_annotated");

/**
 * Return a query for a token that changes when the viewer's default feed
 * page can change. It reads only the newest page and stored watermarks, so a
 * poll reads no Events. A Watch that expires on its own moves nothing, so its
 * row shows `watching` until the next read.
 */
export function conversationFeedVersionQuery(
  db: JuniorDatabase,
  userId: string,
) {
  const pin = juniorConversationParticipants;
  const conversationId = juniorConversations.conversationId;
  // The open Inbox items that a running Conversation added. A take or a
  // reassign writes `updated_at`, and it changes whom the item waits on.
  const ownedItemsVersion = (conversation: AnyPgColumn) =>
    sql`(select concat(count(*), '/', max(${juniorInboxItems.updatedAt})) from ${juniorInboxItems} where ${and(
      inboxItemOwnedByThroughSubject(conversation),
      inboxItemNeedsInput(),
    )})`;
  const rowState = (row: typeof juniorConversations) =>
    sql`case
      when ${conversationIsActiveSql(row)}
      then concat('active:', ${ownedItemsVersion(row.conversationId)})
      else ${row.detailVersion}::text
    end`;
  // The tree's members, and the state of each one but the root, which its
  // row holds, plus the root's live authorization requests. A running Thread
  // hides its version, but a Turn can set its title and an archive hides it,
  // so the tree holds both. A Lead's child row reads its Lead's whole tree:
  // that moves the token for other Space work too, but never misses its own.
  const feedRowTreeRoot = sql`coalesce(${juniorConversations.rootConversationId}, ${conversationId})`;
  const child = sql`${feedTree.conversationId} <> ${conversationId}`;
  const active = conversationIsActiveSql(feedTree);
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
        count(*) filter (where ${hasUnexpiredAuthorizationRequest(feedTree.conversationId)})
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
      version: sql<string>`concat_ws(':', count(*), max(${juniorConversationAnnotations.updatedAt}))`,
    })
    .from(juniorConversationAnnotations)
    .innerJoin(
      feedAnnotated,
      eq(
        feedAnnotated.conversationId,
        juniorConversationAnnotations.conversationId,
      ),
    )
    .where(eq(feedAnnotated.rootConversationId, feedRowTreeRoot));
  // Postgres runs the lookups below after the LIMIT, so once for each row
  // on the page.
  const page = db
    .select({
      conversationId,
      channelName: juniorConversations.channelName,
      lastActivityAt: juniorConversations.lastActivityAt,
      pinnedAt: pin.pinnedAt,
      pinPosition: pin.pinPosition,
      state: rowState(juniorConversations).as("state"),
      title: juniorConversations.title,
      activity: shownActivityMinute(
        juniorConversations.executionStatus,
        juniorConversations.lastActivityAt,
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
    .from(juniorConversations)
    .leftJoin(
      pin,
      and(eq(pin.rootConversationId, conversationId), eq(pin.userId, userId)),
    )
    .where(
      and(
        listedConversation(),
        conversationFeedMembershipFilter("active", { kind: "viewer", userId }),
      ),
    )
    // The feed's order. The joined pin replaces its per-row pin lookup, which
    // makes the plan cost high enough to start JIT compilation.
    .orderBy(
      desc(isNotNull(pin.pinnedAt)),
      desc(juniorConversations.lastActivityAt),
      asc(conversationId),
    )
    .limit(CONVERSATION_FEED_LIMIT)
    .as("feed_page");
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
function conversationFeedFilter(options: {
  actorEmail?: string;
  viewer?: User;
}): ConversationFeedMembership | undefined {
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
export async function readConversationFeedFromSql(
  options: {
    actorEmail?: string;
    codeRepositoryId?: string;
    /** `nextCursor` of the previous page. */
    cursor?: string | undefined;
    /** Extra row content that costs a query. */
    include?: readonly ConversationFeedInclude[];
    limit?: number;
    /** Receives how many waiting rows from outside the page were added. */
    onWaitingRows?: (count: number) => void;
    q?: string | undefined;
    spaceId?: string | undefined;
    status?: "active" | "archived";
    viewer?: User;
  } = {},
): Promise<ConversationFeed> {
  const nowMs = Date.now();
  const db = getDb();
  const filter =
    options.codeRepositoryId || options.spaceId
      ? undefined
      : conversationFeedFilter(options);
  const query = options.q?.trim().toLowerCase() || undefined;
  // A reference or a link also finds its object by its subject, such as a
  // pull request after a rename of its repository.
  const querySubjects = query
    ? (await resolveAnnotationFilter(db, query)).subjects
    : [];
  const status: "active" | "archived" | "all" =
    query || options.codeRepositoryId ? "all" : (options.status ?? "active");
  const cursor = options.cursor
    ? decodeConversationFeedCursor(options.cursor)
    : undefined;
  const limit = options.limit ?? CONVERSATION_FEED_LIMIT;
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
      ? conversationRows(db, {
          ...feedQuery,
          pinnedForUserId: { pinned: true, userId: filter.userId },
        })
      : [],
    conversationRows(db, {
      ...feedQuery,
      ...(cursor ? { cursor } : undefined),
      // One more row than the page tells if another page follows.
      limit: limit + 1,
      ...(pinsFirst
        ? { pinnedForUserId: { pinned: false, userId: filter.userId } }
        : undefined),
    }),
    // Needs you shows every conversation that waits on the viewer, so the
    // first page also holds the waiting ones that fall outside it.
    firstPage
      ? conversationRows(db, {
          filter,
          include,
          includePrivateMatches: true,
          // Pins already show. The waiting rows inside the page sort first,
          // so this reads past them to one more row than the cap.
          limit: limit + CONVERSATION_FEED_WAITING_LIMIT + 1,
          pinnedForUserId: { pinned: false, userId: filter.userId },
          status: "active",
          waitingForUserId: filter.userId,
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
    waitingRowsTruncated = outsidePage.length > CONVERSATION_FEED_WAITING_LIMIT;
    const waiting = outsidePage.slice(0, CONVERSATION_FEED_WAITING_LIMIT);
    options.onWaitingRows?.(waiting.length);
    rows.push(...waiting);
  }
  const conversations = rows.map((row) => conversationFromRecordRow(row));
  const conversationIds = conversations.map(
    (conversation) => conversation.conversationId,
  );
  // A Lead's Thread is a feed row whose root is the Lead.
  const rootConversationIds = [
    ...new Set(
      conversations.map(
        (conversation) =>
          conversation.rootConversationId ?? conversation.conversationId,
      ),
    ),
  ];
  // Every child of these roots, read once for work owners and Threads.
  const conversationTrees = readConversationTrees(db, conversationIds);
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
    readConversationAccessRows(db, conversationIds),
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
    listConversationAnnotationsById(db, conversationIds),
    readConversationAuxiliaryCostsFromSql(db, conversationIds),
    readConversationTreeMetricsFromSql(db, conversationIds),
    readConversationParticipants(db, conversationIds),
    resolveSlackTeamDomains(
      conversations.flatMap((conversation) =>
        conversation.location?.provider === "slack"
          ? [conversation.location.teamId]
          : [],
      ),
    ),
    conversationTrees
      .then((tree) => listConversationWork(conversationIds, tree))
      .then(async (work) => ({
        work,
        // Priority uses this time only for finished assigned work. Skip the
        // message scan for every other Conversation.
        lastUserMessageAt: await readLastUserMessageAtByConversation(
          db,
          work.assignedIds.filter(
            (conversationId) => work.finishedAtById[conversationId],
          ),
        ),
      })),
    readConversationActivityPreviews(db, conversationIds),
    readAutomationTitlesByConversationId(conversations),
    readFirstHumanMessageTexts(db, conversations),
    readConversationTreeStates(db, conversationIds, options.viewer?.id),
    // A Thread shows only while its root is not archived.
    readFeedThreadRecords(
      db,
      conversations
        .filter(
          (conversation) =>
            conversation.archivedAtMs === undefined &&
            feedRowShowsThreads(conversation.kind),
        )
        .map(({ conversationId }) => conversationId),
      options.viewer?.id,
    ),
    readSpaceRefs(
      db,
      conversations.flatMap(({ spaceId }) => (spaceId ? [spaceId] : [])),
    ),
  ]);
  const accessByConversation = conversationAccessFromRows(
    accessRows,
    options.viewer ? new Set(participantsByRoot.keys()) : new Set(),
  );
  const tenantByConversation = new Map(
    rows.flatMap((row) => {
      const tenantId = conversationSlackTenantId({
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
        getSqlExecutor(),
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
        options.viewer,
        visibleAnnotationsByConversation,
      ).then((live) =>
        listConversationSidebarAnnotations(conversationIds, live),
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
      const summary = conversationSummaryFromStoredConversation({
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
        ...(row.awaitingAuthorization
          ? { awaitingAuthorization: true as const }
          : undefined),
        ...(row.latestTurnFailed
          ? { latestTurnFailed: true as const }
          : undefined),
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
        isPriority: isConversationPriority(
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
          nextCursor: encodeConversationFeedCursor({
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
export async function readConversationFeed(
  options: {
    actorEmail?: string;
    codeRepositoryId?: string;
    cursor?: string;
    include?: readonly ConversationFeedInclude[];
    onWaitingRows?: (count: number) => void;
    q?: string | undefined;
    spaceId?: string | undefined;
    status?: "active" | "archived";
    viewer?: User;
  } = {},
): Promise<ConversationFeed> {
  // Not parsed here: each caller's edge validates what it sends. The HTTP
  // route parses the feed in `jsonResponse`, and the MCP SDK checks
  // `structuredContent` against the tool's output schema.
  return readConversationFeedFromSql(options);
}
