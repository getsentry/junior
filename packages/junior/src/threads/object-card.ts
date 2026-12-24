import type { BaseContext } from "@/base-context";
import type { JuniorDatabase } from "@/db/db";
import type { ObjectAnnotation, User } from "@sentry/junior-plugin-api";
import { readAutomationTitlesByThreadId } from "@/threads/automation-titles";
import {
  getDashboardLinkFilter,
  getDashboardThreadLink,
  parseDashboardThreadLink,
} from "@/chat/dashboard-link";
import { readThreadAccessFromSql } from "@/threads/access";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import { readThreadParticipants } from "@/threads/participants";
import { threadSummaryFromStoredThread } from "@/threads/summary";
import { readThreadRecordsFromSql } from "@/threads/record";
import { threadObjectCard } from "@/threads/thread-card";
import type {
  ObjectLinkType,
  PrefetchedObjectCard,
} from "@/chat/object-cards/link-types";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/object-cards/annotation-subject";

export async function canViewThreadLink(
  app: Pick<BaseContext, "config">,
  db: JuniorDatabase,
  viewer: User,
  url: URL,
): Promise<boolean> {
  const threadId = parseDashboardThreadLink(app, url.href);
  if (!threadId) return false;
  return (
    (await readThreadAccessFromSql(db, [threadId], viewer)).get(threadId)
      ?.canViewPrivateContent ?? false
  );
}

export async function resolveThreadLink(
  app: Pick<BaseContext, "config" | "sql">,
  db: JuniorDatabase,
  viewer: User,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const prefetched = (await prefetchThreadLinks(app, db, viewer, [url])).get(
    url.href,
  );
  return prefetched?.canView ? prefetched.object : undefined;
}

export async function prefetchThreadLinks(
  app: Pick<BaseContext, "config" | "sql">,
  db: JuniorDatabase,
  viewer: User,
  urls: readonly URL[],
): Promise<Map<string, PrefetchedObjectCard>> {
  const links = urls.flatMap((url) => {
    const threadId = parseDashboardThreadLink(app, url.href);
    const canonicalUrl = threadId
      ? getDashboardThreadLink(app, threadId)
      : undefined;
    return threadId && canonicalUrl
      ? [{ canonicalUrl, threadId, href: url.href }]
      : [];
  });
  const ids = [...new Set(links.map((link) => link.threadId))];
  const [records, accesses] = await Promise.all([
    readThreadRecordsFromSql(db, ids),
    readThreadAccessFromSql(db, ids, viewer),
  ]);
  const visible = ids.flatMap((id) => {
    const record = records.get(id);
    return record && accesses.get(id)?.canViewPrivateContent ? [record] : [];
  });
  const threads = visible.map((record) => record.conversation);
  const [firstTexts, automationTitles, participants] = await Promise.all([
    readFirstHumanMessageTexts(db, threads),
    readAutomationTitlesByThreadId(app, threads),
    readThreadParticipants(
      db,
      threads.map((thread) => thread.threadId),
    ),
  ]);
  return new Map(
    links.map(
      ({ canonicalUrl, threadId, href }): [string, PrefetchedObjectCard] => {
        const access = accesses.get(threadId);
        const record = records.get(threadId);
        if (!access?.canViewPrivateContent) return [href, { canView: false }];
        if (!record) return [href, { canView: true }];
        const { conversation } = record;
        return [
          href,
          {
            canView: true,
            object: threadObjectCard({
              description: conversation.summary,
              participants: participants.get(threadId) ?? [],
              summary: threadSummaryFromStoredThread({
                access,
                automationTitle: automationTitles.get(threadId),
                conversation,
                durationMs: 0,
                firstHumanMessageText: firstTexts.get(threadId),
                status: record.status,
                turnActive: record.turnActive,
              }),
              url: canonicalUrl,
            }),
          },
        ];
      },
    ),
  );
}

export function threadLinkTypes(
  app: Pick<BaseContext, "config">,
): ObjectLinkType[] {
  const threads = getDashboardLinkFilter(app, "/conversations/*");
  return threads
    ? [
        {
          cacheCards: true,
          cacheOnlyReads: true,
          canView: (app, viewer, url) =>
            canViewThreadLink(app, app.sql.db(), viewer, url),
          filters: [threads],
          objectTypes: ["conversation"],
          owner: CORE_ANNOTATION_PLUGIN,
          prefetch: (app, viewer, urls) =>
            prefetchThreadLinks(app, app.sql.db(), viewer, urls),
          resolve: (app, viewer, url) =>
            resolveThreadLink(app, app.sql.db(), viewer, url),
        },
      ]
    : [];
}
