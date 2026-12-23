import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CodeChangeState } from "@sentry/junior-plugin-api";
import { arrayContains, eq } from "drizzle-orm";
import type { ThreadReportEvent } from "@/threads/schema/thread";
import { readThreadEventPage } from "@/threads/event-page";
import { annotationLabel } from "@/chat/object-cards/live-annotations";
import { codeChangeUrl } from "@/chat/plugins/code-links";
import { createSqlStore } from "@/threads/sql/store";
import { listThreadAnnotations } from "@/threads/annotations";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";
import {
  transcriptEntriesFromReportEvents,
  type TranscriptEntry,
} from "@/threads/transcript-entries";

const EVENT_PAGE_SIZE = 500;

export type ThreadMetadataInput = {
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
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  throughSeq: number,
): Promise<ThreadReportEvent[]> {
  const pages: ThreadReportEvent[][] = [];
  let beforeSeq: number | undefined = throughSeq + 1;
  /* oxlint-disable no-await-in-loop -- Each page starts before the oldest event of the page before. */
  do {
    const page = await readThreadEventPage(app, {
      beforeSeq,
      canExposePayload: true,
      threadId,
      limit: EVENT_PAGE_SIZE,
    });
    pages.unshift(page.events);
    beforeSeq = page.previousSeq;
  } while (beforeSeq !== undefined);
  /* oxlint-enable no-await-in-loop */

  const bySequence = new Map<number, ThreadReportEvent>();
  for (const event of pages.flat()) bySequence.set(event.seq, event);
  return [...bySequence.values()].sort((left, right) => left.seq - right.seq);
}

export async function threadMetadataInputFromSql(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  throughSeq: number,
): Promise<ThreadMetadataInput> {
  const db = app.sql.db();
  const thread = await createSqlStore(app.sql, app.state).get({
    threadId,
  });
  if (!thread) {
    throw new Error(`Thread ${threadId} is unavailable`);
  }
  const [events, annotations, codeChanges] = await Promise.all([
    readReportEventsThrough(app, threadId, throughSeq),
    listThreadAnnotations(db, threadId),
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
      .where(arrayContains(juniorCodeChanges.threadIds, [threadId])),
  ]);
  const location = thread.location;
  return {
    ...(thread.title ? { title: thread.title } : undefined),
    visibility: thread.visibility ?? "private",
    ...(location
      ? {
          location: {
            provider: location.provider,
            ...(thread.channelName
              ? { channelName: thread.channelName }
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
