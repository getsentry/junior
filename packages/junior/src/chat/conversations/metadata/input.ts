import type { AppContext } from "@/app/context-types";
import type { CodeChangeState } from "@sentry/junior-plugin-api";
import { arrayContains, eq } from "drizzle-orm";
import type { ConversationReportEvent } from "@/api/schema/conversation";
import { readConversationEventPage } from "@/api/conversations/event-page";
import { annotationLabel } from "@/api/objects/live-annotations";
import { codeChangeUrl } from "@/chat/code/links";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { listConversationAnnotations } from "@/chat/plugins/annotations";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";
import {
  transcriptEntriesFromReportEvents,
  type TranscriptEntry,
} from "@/chat/conversations/transcript-entries";

const EVENT_PAGE_SIZE = 500;

/** What the Conversation metadata model reads for one Conversation. */
export type ConversationMetadataInput = {
  title?: string;
  visibility: "private" | "public";
  location?: { provider: string; channelName?: string };
  entries: TranscriptEntry[];
  codeChanges: {
    repository: string;
    number: number;
    title?: string;
    url: string;
    state: CodeChangeState;
    mergedAt?: string;
    closedAt?: string;
  }[];
  resources: { label: string; url: string }[];
};

async function readReportEventsThrough(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  throughSeq: number,
): Promise<ConversationReportEvent[]> {
  const pages: ConversationReportEvent[][] = [];
  let beforeSeq: number | undefined = throughSeq + 1;
  /* oxlint-disable no-await-in-loop -- Each page starts before the oldest event of the page before. */
  do {
    const page = await readConversationEventPage(app, {
      beforeSeq,
      canExposePayload: true,
      conversationId,
      limit: EVENT_PAGE_SIZE,
    });
    pages.unshift(page.events);
    beforeSeq = page.previousSeq;
  } while (beforeSeq !== undefined);
  /* oxlint-enable no-await-in-loop */

  const bySequence = new Map<number, ConversationReportEvent>();
  for (const event of pages.flat()) bySequence.set(event.seq, event);
  return [...bySequence.values()].sort((left, right) => left.seq - right.seq);
}

/**
 * Build model input from SQL through one durable event. The caller owns the
 * boundary, so a Turn that completes during the read cannot be covered by
 * metadata that never saw it.
 */
export async function conversationMetadataInputFromSql(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  throughSeq: number,
): Promise<ConversationMetadataInput> {
  const db = app.sql.db();
  const conversation = await createSqlStore(app.sql, app.state).get({
    conversationId,
  });
  if (!conversation) {
    throw new Error(`Conversation ${conversationId} is unavailable`);
  }
  const [events, annotations, codeChanges] = await Promise.all([
    readReportEventsThrough(app, conversationId, throughSeq),
    listConversationAnnotations(db, conversationId),
    db
      .select({
        closedAt: juniorCodeChanges.closedAt,
        mergedAt: juniorCodeChanges.mergedAt,
        number: juniorCodeChanges.number,
        provider: juniorCodeChanges.provider,
        repository: juniorCodeRepositories.name,
        state: juniorCodeChanges.state,
        title: juniorCodeChanges.title,
      })
      .from(juniorCodeChanges)
      .innerJoin(
        juniorCodeRepositories,
        eq(juniorCodeRepositories.id, juniorCodeChanges.repositoryId),
      )
      .where(
        arrayContains(juniorCodeChanges.conversationIds, [conversationId]),
      ),
  ]);
  const location = conversation.location;
  return {
    ...(conversation.title ? { title: conversation.title } : undefined),
    visibility: conversation.visibility ?? "private",
    ...(location
      ? {
          location: {
            provider: location.provider,
            ...(conversation.channelName
              ? { channelName: conversation.channelName }
              : undefined),
          },
        }
      : undefined),
    entries: transcriptEntriesFromReportEvents(events),
    codeChanges: codeChanges.flatMap((change) => {
      const url = codeChangeUrl(app, change);
      if (!url) return [];
      return [
        {
          repository: change.repository,
          number: change.number,
          ...(change.title ? { title: change.title } : undefined),
          url,
          state: change.state,
          ...(change.mergedAt
            ? { mergedAt: change.mergedAt.toISOString() }
            : undefined),
          ...(change.closedAt
            ? { closedAt: change.closedAt.toISOString() }
            : undefined),
        },
      ];
    }),
    resources: annotations.flatMap((annotation) => {
      const { url } = annotation;
      if (!url) return [];
      // The plugin label is short, such as `owner/repo#123`.
      const label = annotationLabel(app, { ...annotation, url });
      return [
        {
          label:
            annotation.kind === "object" && annotation.title !== label
              ? `${label} · ${annotation.title}`
              : label,
          url,
        },
      ];
    }),
  };
}
