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
  return { ...feed, threads: feed.threads.map(strip) };
}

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
  const leads = repositoryId || spaceId ? [] : readMockSearchedLeads();
  const conversations = new Map(
    [...report.threads, ...archived.threads, ...leads].map((conversation) => [
      conversation.threadId,
      conversation,
    ]),
  );
  return respond({
    ...report,
    threads: [...conversations.values()].filter((conversation) =>
      conversation.displayTitle.toLowerCase().includes(search),
    ),
  });
}

export function readMockThreadDetailReport(
  threadId: string,
  query: DetailQuery,
) {
  const report = readMockThreadDetail(threadId, query.limit);
  if (!report) return undefined;
  const detail = withMockSpace(withMockReadPosition(report));
  const mailbox = query.mailbox
    ? readMockThreadPendingMessages(threadId)
    : undefined;
  return { detail, mailbox };
}

export function readMockChildAgentsReport(
  threadId: string,
): ThreadChildAgentsReport | undefined {
  const spaceId = mockLeadSpaceId(threadId);
  if (!spaceId) return readMockThreadChildAgents(threadId);
  const rows = filterMockThreadsBySpace(
    readMockThreadFeed(undefined, "active"),
    spaceId,
  ).threads;
  return {
    agents: rows.map((row) => ({
      archivedAt: row.archivedAt ?? null,
      threadId: row.threadId,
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
    threadId,
  };
}
