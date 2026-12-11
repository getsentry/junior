import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import type { ObjectAnnotation, User } from "@sentry/junior-plugin-api";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import {
  getDashboardThreadLink,
  parseDashboardThreadLink,
} from "@/chat/dashboard-link";
import { readThreadAccessFromSql } from "@/threads/access";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import { readThreadParticipants } from "@/threads/participants";
import { threadSummaryFromStoredThread } from "@/threads/summary";
import { readThreadRecordsFromSql } from "@/threads/record";
import { threadObjectCard } from "./cards";
import type { PrefetchedObjectCard } from "./link-types";

/**
 * Return whether the viewer sees the private content of the linked
 * Conversation: a public Conversation, or a private one that they take part
 * in. A link to no Conversation returns false.
 */
export async function canViewThreadLink(
  app: Pick<AppContext, "config">,
  db: JuniorDatabase,
  viewer: User,
  url: URL,
): Promise<boolean> {
  const conversationId = parseDashboardThreadLink(app, url.href);
  if (!conversationId) return false;
  return (
    (await readThreadAccessFromSql(db, [conversationId], viewer)).get(
      conversationId,
    )?.canViewPrivateContent ?? false
  );
}

/**
 * Resolve a dashboard Conversation link for a viewer that
 * `canViewThreadLink` allows. A link to no Conversation returns
 * nothing.
 */
export async function resolveThreadLink(
  app: Pick<AppContext, "config" | "sql">,
  db: JuniorDatabase,
  viewer: User,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const prefetched = (await prefetchThreadLinks(app, db, viewer, [url])).get(
    url.href,
  );
  return prefetched?.canView ? prefetched.object : undefined;
}

/**
 * Read the cards of many Conversation links, with the viewer's access to
 * each, in one batch of statements. Returns each link by `href`.
 */
export async function prefetchThreadLinks(
  app: Pick<AppContext, "config" | "sql">,
  db: JuniorDatabase,
  viewer: User,
  urls: readonly URL[],
): Promise<Map<string, PrefetchedObjectCard>> {
  const links = urls.flatMap((url) => {
    const conversationId = parseDashboardThreadLink(app, url.href);
    const canonicalUrl = conversationId
      ? getDashboardThreadLink(app, conversationId)
      : undefined;
    return conversationId && canonicalUrl
      ? [{ canonicalUrl, conversationId, href: url.href }]
      : [];
  });
  const ids = [...new Set(links.map((link) => link.conversationId))];
  const [records, accesses] = await Promise.all([
    readThreadRecordsFromSql(db, ids),
    readThreadAccessFromSql(db, ids, viewer),
  ]);
  // The card shows only what the viewer's access allows.
  const visible = ids.flatMap((id) => {
    const record = records.get(id);
    return record && accesses.get(id)?.canViewPrivateContent ? [record] : [];
  });
  const conversations = visible.map((record) => record.conversation);
  const [firstTexts, automationTitles, participants] = await Promise.all([
    readFirstHumanMessageTexts(db, conversations),
    readAutomationTitlesByThreadId(app, conversations),
    readThreadParticipants(
      db,
      conversations.map((conversation) => conversation.conversationId),
    ),
  ]);
  return new Map(
    links.map(
      ({
        canonicalUrl,
        conversationId,
        href,
      }): [string, PrefetchedObjectCard] => {
        const access = accesses.get(conversationId);
        const record = records.get(conversationId);
        if (!access?.canViewPrivateContent) return [href, { canView: false }];
        if (!record) return [href, { canView: true }];
        const { conversation } = record;
        return [
          href,
          {
            canView: true,
            object: threadObjectCard({
              description: conversation.summary,
              participants: participants.get(conversationId) ?? [],
              summary: threadSummaryFromStoredThread({
                access,
                automationTitle: automationTitles.get(conversationId),
                conversation,
                durationMs: 0,
                firstHumanMessageText: firstTexts.get(conversationId),
                status: record.status,
              }),
              url: canonicalUrl,
            }),
          },
        ];
      },
    ),
  );
}
