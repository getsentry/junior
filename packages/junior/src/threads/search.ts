import type { AppContext } from "@/app/context-types";
import {
  and,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import type * as z from "zod";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { threadSimilarity, embedThreadQuery } from "@/threads/embedding";
import { threadSearchVector } from "@/threads/metadata/store";
import { loadAnnotationLabeler } from "@/threads/annotation-labels";
import { listThreadAnnotationsById } from "@/chat/plugins/annotations";
import {
  annotationMatches,
  hasMatchingAnnotation,
  treeHasMatchingAnnotation,
  type AnnotationFilter,
} from "@/threads/sql/annotation-filter";
import {
  threadStatusColumn,
  type StoredThreadStatus,
} from "@/threads/sql/stored-status";
import {
  juniorAutomationRuns,
  juniorThreadEmbeddings,
  juniorThreadParticipants,
  juniorThreads,
  juniorDestinations,
} from "@/db/schema";
import { isPublicThread } from "@/threads/sql/privacy";
import { listedKind } from "@/threads/sql/listed";
import type { ListedThreadKind } from "@/threads/kind-behavior";

const MAX_LINKS = 5;
const MIN_VECTOR_SIMILARITY = 0.4;

export interface ThreadSearchLink {
  label: string;
  url: string;
}

export interface ThreadSearchResult {
  archived: boolean;
  channelName?: string;
  conversationId: string;
  excerpt?: string;
  kind?: ListedThreadKind;
  links: ThreadSearchLink[];
  providerDestinationId?: string;
  rootConversationId: string;
  status: StoredThreadStatus;
  summary?: string;
  title?: string;
  transcriptPurged: boolean;
  updatedAtMs: number;
}

export interface ThreadSearchChannelPort {
  channelFilterSchema: z.ZodString;
  describeMatch(
    match: ThreadSearchResult,
    options: { includeUrl: boolean },
  ): Promise<{
    channel_id?: string;
    channel_name?: string;
    url?: string;
  }>;
  resolveChannel(input: string): Promise<string>;
}

export interface ThreadSearch {
  afterMs?: number;
  automationId?: string;
  annotation?: AnnotationFilter;
  annotationOnSelf?: boolean;
  beforeMs?: number;
  channelId?: string;
  conversationIds?: readonly string[];
  includeArchived: boolean;
  limit: number;
  query?: string;
  rootsOnly: boolean;
  team?: {
    automationId?: string | undefined;
    personUserId?: string | undefined;
  };
  participantUserId?: string;
  statuses?: readonly StoredThreadStatus[];
}

export async function searchThreads(
  app: Pick<AppContext, "config" | "plugins" | "state">,
  db: JuniorDatabase,
  args: {
    embedder?: PluginEmbedder;
    requesterConversationId: string;
    search: ThreadSearch;
  },
): Promise<ThreadSearchResult[]> {
  const { embedder, requesterConversationId, search } = args;
  const conversations = juniorThreads;
  const roots = alias(juniorThreads, "target_roots");
  const requesterRoot = alias(juniorThreads, "requester_roots");
  const embeddings = juniorThreadEmbeddings;
  const query = search.query?.trim() || undefined;
  const queryVector =
    query && embedder ? await embedThreadQuery(embedder, query) : undefined;
  const similarity = queryVector ? threadSimilarity(queryVector) : undefined;
  const tsquery = sql`websearch_to_tsquery('english', ${query ?? ""})`;
  const searchVector = threadSearchVector;
  const [requester] = await db
    .select({ rootId: conversations.rootConversationId })
    .from(conversations)
    .where(eq(conversations.conversationId, requesterConversationId))
    .limit(1);
  const requesterRootId = requester?.rootId ?? requesterConversationId;
  const ownTree = eq(conversations.rootConversationId, requesterRootId);
  const runOf = (automationId: string) =>
    inArray(
      conversations.rootConversationId,
      db
        .select({ conversationId: juniorAutomationRuns.conversationId })
        .from(juniorAutomationRuns)
        .where(eq(juniorAutomationRuns.automationId, automationId)),
    );
  const participates = (userId: string) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(juniorThreadParticipants)
        .where(
          and(
            eq(
              juniorThreadParticipants.rootConversationId,
              roots.conversationId,
            ),
            eq(juniorThreadParticipants.userId, userId),
          ),
        ),
    );
  const { team } = search;
  const conditions: (SQL | undefined)[] = [
    listedKind(roots),
    search.rootsOnly
      ? or(
          eq(conversations.conversationId, conversations.rootConversationId),
          team ? ownTree : undefined,
        )
      : undefined,
    team
      ? ne(conversations.conversationId, requesterConversationId)
      : ne(conversations.rootConversationId, requesterRootId),
    or(
      isPublicThread(conversations),
      eq(
        roots.destinationId,
        db
          .select({ destinationId: requesterRoot.destinationId })
          .from(requesterRoot)
          .where(eq(requesterRoot.conversationId, requesterRootId)),
      ),
    ),
    search.annotation
      ? or(
          search.annotationOnSelf
            ? undefined
            : treeHasMatchingAnnotation(
                conversations.conversationId,
                annotationMatches(search.annotation),
              ),
          hasMatchingAnnotation(
            conversations.conversationId,
            search.annotation,
          ),
        )
      : undefined,
    search.automationId ? runOf(search.automationId) : undefined,
    search.statuses
      ? inArray(conversations.status, [...search.statuses])
      : undefined,
    search.participantUserId
      ? participates(search.participantUserId)
      : undefined,
    search.conversationIds
      ? inArray(conversations.conversationId, [...search.conversationIds])
      : undefined,
    search.includeArchived
      ? undefined
      : and(isNull(conversations.archivedAt), isNull(roots.archivedAt)),
    search.channelId
      ? eq(juniorDestinations.providerDestinationId, search.channelId)
      : undefined,
    search.afterMs !== undefined
      ? gte(conversations.lastActivityAt, new Date(search.afterMs))
      : undefined,
    search.beforeMs !== undefined
      ? lt(conversations.lastActivityAt, new Date(search.beforeMs))
      : undefined,
    query
      ? or(
          sql`${searchVector} @@ ${tsquery}`,
          ilike(conversations.title, `%${escapeLike(query)}%`),
          similarity
            ? sql`${similarity} >= ${MIN_VECTOR_SIMILARITY}`
            : undefined,
        )
      : undefined,
  ];

  const newestFirst = desc(conversations.lastActivityAt);
  const wordRank = sql`coalesce(ts_rank_cd(${searchVector}, ${tsquery}, 32), 0)`;
  const teamRank = team
    ? [
        desc(
          sql`case when ${team.automationId ? or(ownTree, runOf(team.automationId)) : ownTree} then 2 when ${team.personUserId ? participates(team.personUserId) : sql`false`} then 1 else 0 end`,
        ),
      ]
    : [];
  const order = query
    ? [
        ...teamRank,
        desc(
          similarity ? sql`${wordRank} + coalesce(${similarity}, 0)` : wordRank,
        ),
        newestFirst,
      ]
    : [...teamRank, newestFirst];
  const excerpt = query
    ? sql<
        string | null
      >`ts_headline('english', coalesce(${conversations.summary}, ''), ${tsquery}, 'MaxFragments=2, MinWords=8, MaxWords=40, FragmentDelimiter=" … ", StartSel=**, StopSel=**')`
    : sql<string | null>`null`;
  const rows = await db
    .select({
      archivedAt: conversations.archivedAt,
      rootArchivedAt: roots.archivedAt,
      channelName: juniorDestinations.displayName,
      conversationId: conversations.conversationId,
      excerpt: excerpt.as("excerpt"),
      kind: sql<ListedThreadKind | null>`${conversations.kind}`,
      lastActivityAt: conversations.lastActivityAt,
      providerDestinationId: juniorDestinations.providerDestinationId,
      rootConversationId: roots.conversationId,
      status: threadStatusColumn(conversations),
      summary: conversations.summary,
      title: conversations.title,
      transcriptPurgedAt: conversations.transcriptPurgedAt,
    })
    .from(conversations)
    .innerJoin(
      roots,
      eq(roots.conversationId, conversations.rootConversationId),
    )
    .innerJoin(
      juniorDestinations,
      eq(juniorDestinations.id, roots.destinationId),
    )
    .leftJoin(
      embeddings,
      and(
        eq(embeddings.conversationId, conversations.conversationId),
        eq(embeddings.throughSeq, conversations.metadataThroughSeq),
      ),
    )
    .where(and(...conditions))
    .orderBy(...order)
    .limit(search.limit);

  const annotations = await listThreadAnnotationsById(
    db,
    rows.map((row) => row.conversationId),
  );
  const label = await loadAnnotationLabeler(app);
  return rows.map((row) => {
    const links = (annotations.get(row.conversationId) ?? [])
      .flatMap(({ url, ...annotation }) =>
        url ? [{ label: label({ ...annotation, url }), url }] : [],
      )
      .slice(0, MAX_LINKS);
    return {
      archived: row.archivedAt !== null || row.rootArchivedAt !== null,
      ...(row.channelName ? { channelName: row.channelName } : undefined),
      conversationId: row.conversationId,
      ...(row.excerpt ? { excerpt: row.excerpt } : undefined),
      ...(row.kind ? { kind: row.kind } : undefined),
      links,
      ...(row.providerDestinationId
        ? { providerDestinationId: row.providerDestinationId }
        : undefined),
      rootConversationId: row.rootConversationId,
      status: row.status,
      ...(row.summary ? { summary: row.summary } : undefined),
      ...(row.title ? { title: row.title } : undefined),
      transcriptPurged: row.transcriptPurgedAt !== null,
      updatedAtMs: row.lastActivityAt.getTime(),
    };
  });
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}
