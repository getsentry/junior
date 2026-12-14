import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { findObjectLinkType } from "@/api/objects/link-types";
import { codeChangeSubjectKinds } from "@/inbox/subject-links";
import { subjectKindPlugin, type InboxItemSubject } from "@/inbox/subjects";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorThreadAnnotations,
  juniorThreads,
} from "@/db/schema";

const annotations = juniorThreadAnnotations;

export interface AnnotationFilter {
  references: readonly string[];
  subjects: readonly InboxItemSubject[];
}

const CODE_CHANGE_REFERENCE = /^(\S+)#(\d{1,9})$/;

interface CodeChangeReference {
  number: number;
  provider?: string;
  repository: string;
}

function codeChangeReference(
  text: string,
  provider?: string,
): CodeChangeReference | undefined {
  const match = CODE_CHANGE_REFERENCE.exec(text);
  if (!match?.[1] || !match[2]) return undefined;
  return {
    number: Number(match[2]),
    ...(provider ? { provider } : undefined),
    repository: match[1],
  };
}

function linkLabel(
  text: string,
  plugins: readonly PluginRegistration[],
): { label: string; provider: string } | undefined {
  const url = URL.parse(text);
  if (!url) return undefined;
  const linkTypes = plugins.flatMap((plugin) =>
    (plugin.objectLinks ?? []).map((link) => ({
      filters: link.filters,
      label: link.label,
      provider: plugin.manifest.name,
    })),
  );
  const linkType = findObjectLinkType(linkTypes, url);
  const label = linkType?.label?.(url)?.toLowerCase();
  return linkType && label ? { label, provider: linkType.provider } : undefined;
}

async function readCodeChangeSubjects(
  db: JuniorDatabase,
  references: readonly CodeChangeReference[],
  plugins: readonly PluginRegistration[],
): Promise<InboxItemSubject[]> {
  const kinds = codeChangeSubjectKinds(plugins);
  if (references.length === 0 || kinds.length === 0) return [];
  const providers = [
    ...new Set(kinds.flatMap((kind) => subjectKindPlugin(kind) ?? [])),
  ];
  const rows = await db
    .select({
      provider: juniorCodeChanges.provider,
      providerId: juniorCodeChanges.providerId,
    })
    .from(juniorCodeChanges)
    .innerJoin(
      juniorCodeRepositories,
      eq(juniorCodeRepositories.id, juniorCodeChanges.repositoryId),
    )
    .where(
      and(
        inArray(juniorCodeChanges.provider, providers),
        or(
          ...references.map((reference) =>
            and(
              sql`lower(${juniorCodeRepositories.name}) = ${reference.repository}`,
              eq(juniorCodeChanges.number, reference.number),
              reference.provider
                ? eq(juniorCodeChanges.provider, reference.provider)
                : undefined,
            ),
          ),
        ),
      ),
    );
  return rows.flatMap((row) =>
    kinds
      .filter((kind) => subjectKindPlugin(kind) === row.provider)
      .map((kind) => ({ id: row.providerId, kind })),
  );
}

export async function resolveAnnotationFilter(
  db: JuniorDatabase,
  text: string,
  plugins: readonly PluginRegistration[],
): Promise<AnnotationFilter> {
  const reference = text.trim().toLowerCase();
  const link = linkLabel(text.trim(), plugins);
  const changes = [
    codeChangeReference(reference),
    link ? codeChangeReference(link.label, link.provider) : undefined,
  ].flatMap((change) => change ?? []);
  return {
    references: link ? [reference, link.label] : [reference],
    subjects: await readCodeChangeSubjects(db, changes, plugins),
  };
}

export function annotationMatches(filter: AnnotationFilter): SQL {
  const key = sql`lower(${annotations.key})`;
  return (
    or(
      ...filter.references.map(
        (reference) =>
          sql`(${key} = ${reference} or starts_with(${key}, ${`${reference}#`}) or lower(${annotations.url}) = ${reference})`,
      ),
      ...filter.subjects.map((subject) =>
        and(
          eq(annotations.subjectKind, subject.kind),
          eq(annotations.subjectId, subject.id),
        ),
      ),
    ) ?? sql`false`
  );
}

export function hasMatchingAnnotation(
  conversationId: AnyPgColumn,
  filter: AnnotationFilter,
): SQL {
  return sql`exists (
    select 1
    from ${annotations}
    where ${and(
      eq(annotations.conversationId, conversationId),
      annotationMatches(filter),
    )}
  )`;
}

const ANNOTATED_ALIAS = "annotated_conversations";

export function treeHasMatchingAnnotation(
  rootConversationId: AnyPgColumn,
  matches: SQL,
): SQL {
  const annotated = alias(juniorThreads, ANNOTATED_ALIAS);
  return sql`exists (
    select 1
    from ${annotations}
    inner join ${juniorThreads} as ${sql.identifier(ANNOTATED_ALIAS)}
      on ${annotated.conversationId} = ${annotations.conversationId}
    where ${and(eq(annotated.rootConversationId, rootConversationId), matches)}
  )`;
}
