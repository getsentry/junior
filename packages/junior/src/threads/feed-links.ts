import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import { THREAD_FEED_LINK_LIMIT } from "@/threads/schema/feed";
import { parseDashboardThreadLink } from "@/chat/dashboard-link";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAttachments,
  juniorThreads,
  juniorMessageAttachments,
} from "@/db/schema";
import { safeLinkUrl } from "@/net/link-url";
import type { AppContext } from "@/app/context-types";

const RECENT_USE_LIMIT = 20;
const CANDIDATE_LINK_LIMIT = THREAD_FEED_LINK_LIMIT + 3;

export function annotationUrls(
  annotations: ReadonlyArray<{ url?: string | null }> | undefined,
): Set<string> {
  return new Set(
    (annotations ?? []).flatMap(({ url }) => {
      const href = safeLinkUrl(url);
      return href ? [href] : [];
    }),
  );
}

export function pickFeedLinks(
  app: Pick<AppContext, "config">,
  conversationId: string,
  urls: readonly string[],
  shown: ReadonlySet<string>,
): string[] {
  const links: string[] = [];
  for (const link of urls) {
    const href = safeLinkUrl(link);
    if (
      !href ||
      links.includes(href) ||
      shown.has(href) ||
      parseDashboardThreadLink(app, href) === conversationId
    ) {
      continue;
    }
    links.push(href);
    if (links.length >= THREAD_FEED_LINK_LIMIT) break;
  }
  return links;
}

export function feedLinksSql(db: JuniorDatabase): SQL<string[] | null> {
  const m = juniorMessageAttachments;
  const recentUses = db
    .select({ attachmentId: m.attachmentId, position: m.position, seq: m.seq })
    .from(m)
    .where(eq(m.conversationId, juniorThreads.conversationId))
    .orderBy(desc(m.seq), asc(m.position))
    .limit(RECENT_USE_LIMIT)
    .as("recent_uses");
  const distinctUses = db
    .selectDistinctOn([recentUses.attachmentId], {
      attachmentId: recentUses.attachmentId,
      position: recentUses.position,
      seq: recentUses.seq,
    })
    .from(recentUses)
    .orderBy(
      recentUses.attachmentId,
      desc(recentUses.seq),
      asc(recentUses.position),
    )
    .as("distinct_uses");
  const candidates = db
    .select({
      attachmentId: distinctUses.attachmentId,
      position: distinctUses.position,
      seq: distinctUses.seq,
    })
    .from(distinctUses)
    .orderBy(desc(distinctUses.seq), asc(distinctUses.position))
    .limit(CANDIDATE_LINK_LIMIT)
    .as("candidate_uses");
  const urls = db
    .select({
      urls: sql`array_agg(${juniorAttachments.url} order by ${candidates.seq} desc, ${candidates.position})`,
    })
    .from(candidates)
    .innerJoin(
      juniorAttachments,
      and(
        eq(juniorAttachments.id, candidates.attachmentId),
        isNotNull(juniorAttachments.url),
        isNull(juniorAttachments.deleteRequestedAt),
      ),
    );
  return sql<string[] | null>`(${urls})`;
}
