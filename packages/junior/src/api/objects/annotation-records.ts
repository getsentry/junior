/**
 * The state that a page load shows for an Annotation, from the core record
 * of its object type: a code change or a Ticket. The record is read by the
 * Annotation's subject, one query per type for a whole page.
 */
import type { ConversationAnnotation } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { codeChangeUrl } from "@/chat/code/links";
import {
  subjectRecordProvider,
  type SubjectRecord,
} from "@/chat/inbox-items/subject-links";
import { annotationSubject } from "@/chat/plugins/annotations";
import { readTicketStates } from "@/chat/tickets/store";
import type { JuniorDatabase } from "@/db/db";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";

/** What a card shows from its object's record. */
export interface AnnotationRecordState {
  status: string;
  title?: string;
  /** The current link, which follows a renamed repository. */
  url?: string;
}

interface RecordRef {
  annotation: ConversationAnnotation;
  provider: string;
  providerId: string;
  record: SubjectRecord;
}

const refKey = (ref: { provider: string; providerId: string }) =>
  `${ref.provider}\n${ref.providerId}`;

async function readCodeChangeStates(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  refs: readonly RecordRef[],
): Promise<Map<string, AnnotationRecordState>> {
  if (refs.length === 0) return new Map();
  const changes = juniorCodeChanges;
  const rows = await db
    .select({
      draft: changes.draft,
      number: changes.number,
      provider: changes.provider,
      providerId: changes.providerId,
      repository: juniorCodeRepositories.name,
      state: changes.state,
      title: changes.title,
    })
    .from(changes)
    .innerJoin(
      juniorCodeRepositories,
      eq(juniorCodeRepositories.id, changes.repositoryId),
    )
    .where(
      and(
        inArray(changes.provider, [
          ...new Set(refs.map((ref) => ref.provider)),
        ]),
        inArray(changes.providerId, [
          ...new Set(refs.map((ref) => ref.providerId)),
        ]),
      ),
    );
  return new Map(
    rows.map((row) => {
      const url = codeChangeUrl(app, row);
      return [
        refKey(row),
        {
          status: row.state === "open" && row.draft ? "draft" : row.state,
          ...(row.title ? { title: row.title } : undefined),
          ...(url ? { url } : undefined),
        },
      ];
    }),
  );
}

/**
 * Read the record state of each Annotation whose subject kind names a code
 * change or a Ticket. An Annotation with no record is left out.
 */
export async function readAnnotationRecords(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  annotations: readonly ConversationAnnotation[],
): Promise<Map<ConversationAnnotation, AnnotationRecordState>> {
  const refs = annotations.flatMap((annotation): RecordRef[] => {
    const subject = annotationSubject(annotation.plugin, annotation);
    if (!subject) return [];
    return (["codeChange", "ticket"] as const).flatMap((record) => {
      const provider = subjectRecordProvider(subject.kind, app.plugins, record);
      return provider
        ? [{ annotation, provider, providerId: subject.id, record }]
        : [];
    });
  });
  const [changes, tickets] = await Promise.all([
    readCodeChangeStates(
      app,
      db,
      refs.filter((ref) => ref.record === "codeChange"),
    ),
    readTicketStates(
      db,
      refs.filter((ref) => ref.record === "ticket"),
    ),
  ]);
  return new Map(
    refs.flatMap(
      (ref): Array<[ConversationAnnotation, AnnotationRecordState]> => {
        if (ref.record === "codeChange") {
          const state = changes.get(refKey(ref));
          return state ? [[ref.annotation, state]] : [];
        }
        const ticket = tickets.get(refKey(ref));
        return ticket
          ? [
              [
                ref.annotation,
                {
                  status: ticket.state,
                  ...(ticket.title ? { title: ticket.title } : undefined),
                },
              ],
            ]
          : [];
      },
    ),
  );
}
