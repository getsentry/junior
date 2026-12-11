import {
  threadDetailQuerySchema,
  threadFeedQuerySchema,
  type ThreadChildAgentsReport,
  type ThreadFeed,
  type ThreadFeedItem,
} from "@sentry/junior/api/schema";
import type { z } from "zod";
import { filterMockThreadsByRepository } from "./code-repository";
import { mockThreadFeedPage } from "./feed-page";
import {
  readMockThreadChildAgents,
  readMockThreadDetail,
  readMockThreadFeed,
  readMockThreadPendingMessages,
  withMockImageOrigin,
} from "./fixtures";
import { withMockReadPosition } from "./read-positions";
import { mockLeadSpaceId } from "./sends";
import {
  filterMockThreadsBySpace,
  mockTreeState,
  readMockSearchedLeads,
  withMockSpace,
  withMockSpaces,
} from "./spaces";

type FeedQuery = z.output<typeof threadFeedQuerySchema>;
type DetailQuery = z.output<typeof threadDetailQuerySchema>;

/** Keep feed row `links` and `media` only where `include=` asks, as the API does. */
function withMockFeedIncludes(
  feed: ThreadFeed,
  include: readonly ("links" | "media")[],
): ThreadFeed {
  const strip = (item: ThreadFeedItem): ThreadFeedItem => {
    const { links, media, threads, ...row }: ThreadFeedItem = item;
    const kept: ThreadFeedItem = row;
    if (links && include.includes("links")) kept.links = links;
    if (media && include.includes("media")) kept.media = media;
    if (threads) kept.threads = threads.map(strip);
    return kept;
  };
  return { ...feed, conversations: feed.conversations.map(strip) };
}

/**
 * Build the page that `GET /conversations` answers, with image URLs on
 * `origin`. Undefined means the cursor is invalid.
 */
export function readMockThreadFeedPage(
  query: FeedQuery,
  origin: string,
): ThreadFeed | undefined {
  const repositoryId = query.codeRepositoryId;
  const { spaceId } = query;
  const readFeed = (status: "active" | "archived") => {
    const feed = withMockSpaces(readMockThreadFeed(query.actorEmail, status));
    if (repositoryId) return filterMockThreadsByRepository(feed, repositoryId);
    if (spaceId) return filterMockThreadsBySpace(feed, spaceId);
    return feed;
  };
  const respond = (feed: ThreadFeed) => {
    const page = mockThreadFeedPage(feed, {
      ...(query.cursor ? { cursor: query.cursor } : undefined),
      pinsFirst:
        !query.q && !repositoryId && !spaceId && query.status === "active",
    });
    return page
      ? withMockImageOrigin(withMockFeedIncludes(page, query.include), origin)
      : undefined;
  };
  const report = readFeed(query.status);
  if (!query.q) return respond(report);
  const archived = readFeed("archived");
  const search = query.q.toLowerCase();
  // The viewer's search also finds Spaces, by their Leads.
  const leads = repositoryId || spaceId ? [] : readMockSearchedLeads();
  const conversations = new Map(
    [...report.conversations, ...archived.conversations, ...leads].map(
      (conversation) => [conversation.conversationId, conversation],
    ),
  );
  return respond({
    ...report,
    conversations: [...conversations.values()].filter((conversation) =>
      conversation.displayTitle.toLowerCase().includes(search),
    ),
  });
}

/**
 * Build the detail that `GET /conversations/:conversationId` answers, with
 * the mailbox when the query asks for it. Undefined means not found.
 */
export function readMockThreadDetailReport(
  conversationId: string,
  query: DetailQuery,
) {
  const report = readMockThreadDetail(conversationId, query.limit);
  if (!report) return undefined;
  const detail = withMockSpace(withMockReadPosition(report));
  const mailbox = query.mailbox
    ? readMockThreadPendingMessages(conversationId)
    : undefined;
  return { detail, mailbox };
}

/**
 * Build the child agents that `GET /conversations/:conversationId/agents`
 * answers. A Lead's children are its Space's Conversations, as the API makes
 * them. Undefined means not found.
 */
export function readMockChildAgentsReport(
  conversationId: string,
): ThreadChildAgentsReport | undefined {
  const spaceId = mockLeadSpaceId(conversationId);
  if (!spaceId) return readMockThreadChildAgents(conversationId);
  const rows = filterMockThreadsBySpace(
    readMockThreadFeed(undefined, "active"),
    spaceId,
  ).conversations;
  return {
    agents: rows.map((row) => ({
      archivedAt: row.archivedAt ?? null,
      conversationId: row.conversationId,
      cumulativeDurationMs: row.cumulativeDurationMs,
      ...(row.cumulativeUsage
        ? { cumulativeUsage: row.cumulativeUsage }
        : undefined),
      kind: "thread" as const,
      lastResult:
        row.status === "failed" ? ("failed" as const) : ("done" as const),
      status: row.status,
      title: row.displayTitle,
      treeState: mockTreeState(row),
      updatedAt: row.lastMessageAt ?? row.lastProgressAt,
      watching: row.watching ?? false,
    })),
    conversationId,
  };
}
