import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import {
  threadSubtree,
  threadSubtreeColumns,
  isEmptySubtreeScope,
  type ThreadSubtreeScope,
} from "@/threads/sql/subtree";
import {
  threadAnnotationInputSchema,
  objectSubjectSchema,
  type AnnotationAction,
  type AnnotationPrefix,
  type ThreadAnnotation,
  type ThreadAnnotationInput,
  type ObjectSubject,
  type PluginAnnotations,
  type PluginThreadAnnotations,
  type ListedAnnotation,
} from "@sentry/junior-plugin-api";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadAnnotations,
  juniorThreads,
  juniorTurns,
} from "@/db/schema";
import type { StoredAnnotationJson } from "@/db/schema/thread-annotations";
import {
  threadDetailTouch,
  nextDetailVersion,
  touchThreadDetail,
} from "@/threads/sql/detail-version";
import { pluginSubjectKind, type InboxItemSubject } from "@/db/subject";
import { INBOX_SUBJECT_KINDS } from "@/inbox/subjects";

const table = juniorThreadAnnotations;
const otherRow = alias(juniorThreadAnnotations, "other_annotation");

export const CORE_ANNOTATION_PLUGIN = "junior";

export const ANNOTATION_SUBJECT_KINDS = {
  artifact: "artifact",
  artifactPreview: "artifact_preview",
  automation: INBOX_SUBJECT_KINDS.automation,
  htmlPage: "html_page",
  link: "link",
} as const;

export function annotationSubject(
  plugin: string,
  annotation: ThreadAnnotationInput,
): InboxItemSubject | undefined {
  if (annotation.kind !== "object" || !annotation.subject) return undefined;
  const { id, kind } = annotation.subject;
  return {
    id,
    kind:
      plugin === CORE_ANNOTATION_PLUGIN
        ? kind
        : pluginSubjectKind(plugin, kind),
  };
}

const savedAnnotationJsonSchema = z.looseObject({
  key: z.string(),
  kind: z.enum(["object", "resource_link"]),
  objectType: z.unknown().optional(),
});

function annotationFromRow(row: {
  annotation: unknown;
  threadId: string;
  createdAt: Date;
  plugin: string;
  subjectId: string | null;
  subjectKind: string | null;
  title: string | null;
  updatedAt: Date;
  url: string | null;
}): ThreadAnnotation | undefined {
  const saved = savedAnnotationJsonSchema.safeParse(row.annotation);
  if (!saved.success) return undefined;
  const { key, kind, objectType } = saved.data;
  const parsed = threadAnnotationInputSchema.safeParse(
    kind === "object"
      ? { key, kind, objectType, title: row.title, url: row.url }
      : { key, kind, objectType, url: row.url },
  );
  if (!parsed.success) return undefined;
  const ownKind =
    row.plugin === CORE_ANNOTATION_PLUGIN
      ? row.subjectKind === ANNOTATION_SUBJECT_KINDS.link
        ? undefined
        : row.subjectKind
      : row.subjectKind?.startsWith(`${row.plugin}:`)
        ? row.subjectKind.slice(row.plugin.length + 1)
        : undefined;
  return {
    ...parsed.data,
    ...(parsed.data.kind === "object" && ownKind && row.subjectId
      ? { subject: { id: row.subjectId, kind: ownKind } }
      : undefined),
    plugin: row.plugin,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function replaceAnnotationSubjectId(
  db: JuniorDatabase,
  args: {
    from: string;
    kind: string;
    plugin: string;
    to: string;
    urlPrefix?: string | undefined;
  },
): Promise<void> {
  const table = juniorThreadAnnotations;
  await db
    .update(table)
    .set({ subjectId: args.to })
    .where(
      and(
        eq(table.plugin, args.plugin),
        eq(table.subjectKind, pluginSubjectKind(args.plugin, args.kind)),
        eq(table.subjectId, args.from),
        args.urlPrefix === undefined
          ? undefined
          : sql`starts_with(${table.url}, ${args.urlPrefix})`,
      ),
    );
}

export async function upsertPluginAnnotation(
  db: JuniorDatabase,
  args: {
    action?: AnnotationAction | undefined;
    annotation: ThreadAnnotationInput;
    threadId: string;
    plugin: string;
    subject?: InboxItemSubject | undefined;
  },
): Promise<void> {
  const parsed = threadAnnotationInputSchema.parse(args.annotation);
  const subject = args.subject ?? annotationSubject(args.plugin, parsed);
  const annotation: StoredAnnotationJson = {
    key: parsed.key,
    kind: parsed.kind,
    ...(parsed.objectType ? { objectType: parsed.objectType } : undefined),
  };
  const title = parsed.kind === "object" ? parsed.title : null;
  const now = new Date();
  if (subject) {
    await rekeyBySubject(
      db,
      {
        threadId: args.threadId,
        key: parsed.key,
        kind: parsed.kind,
        plugin: args.plugin,
      },
      subject,
    );
  }
  const action = args.action
    ? {
        action: sql`case when ${table.action} = 'created' then 'created' else ${args.action} end`,
      }
    : undefined;
  const saved = await db
    .with(threadDetailTouch(db, [args.threadId]))
    .insert(table)
    .values({
      action: args.action,
      annotation,
      threadId: args.threadId,
      createdAt: now,
      key: parsed.key,
      kind: parsed.kind,
      plugin: args.plugin,
      subjectId: subject?.id,
      subjectKind: subject?.kind,
      title,
      updatedAt: now,
      url: parsed.url,
    })
    .onConflictDoUpdate({
      target: [table.threadId, table.plugin, table.kind, table.key],
      set: {
        annotation,
        title,
        updatedAt: now,
        url: parsed.url,
        ...(subject
          ? { subjectId: subject.id, subjectKind: subject.kind }
          : undefined),
        ...action,
      },
      ...(subject
        ? {
            setWhere: or(
              isNull(table.subjectId),
              and(
                eq(table.subjectKind, subject.kind),
                eq(table.subjectId, subject.id),
              ),
            ),
          }
        : undefined),
    })
    .returning({ key: table.key });
  if (saved.length > 0 || !subject) return;
  const updated = await db
    .with(threadDetailTouch(db, [args.threadId]))
    .update(table)
    .set({ title, updatedAt: now, url: parsed.url, ...action })
    .where(
      and(
        eq(table.threadId, args.threadId),
        eq(table.plugin, args.plugin),
        eq(table.kind, parsed.kind),
        eq(table.subjectKind, subject.kind),
        eq(table.subjectId, subject.id),
      ),
    )
    .returning({ key: table.key });
  if (updated.length > 0) return;
  await db
    .with(threadDetailTouch(db, [args.threadId]))
    .update(table)
    .set({
      action: args.action ?? null,
      annotation,
      createdAt: now,
      subjectId: subject.id,
      subjectKind: subject.kind,
      title,
      updatedAt: now,
      url: parsed.url,
    })
    .where(
      and(
        eq(table.threadId, args.threadId),
        eq(table.plugin, args.plugin),
        eq(table.kind, parsed.kind),
        eq(table.key, parsed.key),
      ),
    );
}

async function rekeyBySubject(
  db: JuniorDatabase,
  target: { threadId: string; key: string; kind: string; plugin: string },
  subject: InboxItemSubject,
): Promise<void> {
  await db
    .update(table)
    .set({ key: target.key })
    .where(
      and(
        eq(table.threadId, target.threadId),
        eq(table.plugin, target.plugin),
        eq(table.kind, target.kind),
        eq(
          table.key,
          db
            .select({ key: otherRow.key })
            .from(otherRow)
            .where(
              and(
                eq(otherRow.threadId, target.threadId),
                eq(otherRow.plugin, target.plugin),
                eq(otherRow.kind, target.kind),
                eq(otherRow.subjectKind, subject.kind),
                eq(otherRow.subjectId, subject.id),
                ne(otherRow.key, target.key),
              ),
            )
            .orderBy(asc(otherRow.createdAt))
            .limit(1),
        ),
        notExists(
          db
            .select({ key: otherRow.key })
            .from(otherRow)
            .where(
              and(
                eq(otherRow.threadId, target.threadId),
                eq(otherRow.plugin, target.plugin),
                eq(otherRow.kind, target.kind),
                eq(otherRow.key, target.key),
              ),
            ),
        ),
      ),
    );
}

export async function touchAnnotatedThreads(
  db: JuniorDatabase,
  plugin: string,
  subject: ObjectSubject,
): Promise<void> {
  const annotated = db.$with("annotated_conversations").as(
    db
      .select({ threadId: juniorThreads.threadId })
      .from(juniorThreads)
      .where(
        inArray(
          juniorThreads.threadId,
          db
            .select({ threadId: table.threadId })
            .from(table)
            .where(
              and(
                eq(table.subjectKind, pluginSubjectKind(plugin, subject.kind)),
                eq(table.subjectId, subject.id),
              ),
            ),
        ),
      )
      .orderBy(asc(juniorThreads.threadId))
      .for("no key update"),
  );
  await db
    .with(annotated)
    .update(juniorThreads)
    .set({ detailVersion: nextDetailVersion })
    .where(
      inArray(
        juniorThreads.threadId,
        db.select({ threadId: annotated.threadId }).from(annotated),
      ),
    );
}

async function listAnnotationObjects(
  db: JuniorDatabase,
  plugin: string,
  input: { after?: string | undefined; limit: number; named: boolean },
): Promise<ListedAnnotation[]> {
  const limit = z.number().int().positive().max(500).parse(input.limit);
  return await db
    .select({ key: table.key, url: sql<string | null>`max(${table.url})` })
    .from(table)
    .where(
      and(
        input.named
          ? ne(table.subjectKind, ANNOTATION_SUBJECT_KINDS.link)
          : eq(table.subjectKind, ANNOTATION_SUBJECT_KINDS.link),
        eq(table.plugin, plugin),
        input.after === undefined ? undefined : gt(table.key, input.after),
      ),
    )
    .groupBy(table.key)
    .orderBy(asc(table.key))
    .limit(limit);
}

async function nameAnnotationObject(
  db: JuniorDatabase,
  plugin: string,
  key: string,
  object: { subject: ObjectSubject; url: string },
): Promise<void> {
  const subject = objectSubjectSchema.parse(object.subject);
  const url = z.url().max(2048).parse(object.url);
  await db.transaction(async (tx) => {
    const named = await tx
      .update(table)
      .set({
        subjectId: subject.id,
        subjectKind: pluginSubjectKind(plugin, subject.kind),
        url,
      })
      .where(
        and(
          eq(table.subjectKind, ANNOTATION_SUBJECT_KINDS.link),
          eq(table.plugin, plugin),
          eq(table.key, key),
        ),
      )
      .returning({ threadId: table.threadId });
    await touchThreadDetail(tx, [...new Set(named.map((row) => row.threadId))]);
  });
}

async function moveAnnotationObjects(
  db: JuniorDatabase,
  plugin: string,
  move: { from: AnnotationPrefix; to: AnnotationPrefix },
): Promise<void> {
  const { from, to } = move;
  const movedKey = sql`${to.key}::text || substr(${table.key}, length(${from.key}::text) + 1)`;
  const keyMatches = sql`starts_with(${table.key}, ${from.key}::text)`;
  const urlMatches = sql`lower(left(${table.url}, length(${from.url}::text))) = ${from.url.toLowerCase()}::text`;
  const keyMoves = and(
    keyMatches,
    notExists(
      db
        .select({ key: otherRow.key })
        .from(otherRow)
        .where(
          and(
            eq(otherRow.threadId, table.threadId),
            eq(otherRow.plugin, table.plugin),
            eq(otherRow.kind, table.kind),
            eq(otherRow.key, movedKey),
          ),
        ),
    ),
  );
  await db.transaction(async (tx) => {
    const moved = await tx
      .update(table)
      .set({
        key: sql`case when ${keyMoves} then ${movedKey} else ${table.key} end`,
        annotation: sql`case when ${keyMoves} then jsonb_set(${table.annotation}, '{key}', to_jsonb(${movedKey})) else ${table.annotation} end`,
        url: sql`case when ${urlMatches} then ${to.url}::text || substr(${table.url}, length(${from.url}::text) + 1) else ${table.url} end`,
      })
      .where(and(eq(table.plugin, plugin), or(keyMatches, urlMatches)))
      .returning({ threadId: table.threadId });
    await touchThreadDetail(tx, [...new Set(moved.map((row) => row.threadId))]);
  });
}

export function createPluginThreadAnnotations(args: {
  db: () => JuniorDatabase;
  plugin: string;
}): PluginThreadAnnotations {
  return {
    forThread: (threadId) =>
      createPluginAnnotations({
        threadId,
        db: args.db(),
        plugin: args.plugin,
      }),
    listObjects: async (input) =>
      await listAnnotationObjects(args.db(), args.plugin, input),
    nameObject: async (key, object) =>
      await nameAnnotationObject(args.db(), args.plugin, key, object),
    objectsMoved: async (move) =>
      await moveAnnotationObjects(args.db(), args.plugin, move),
    objectChanged: async (subject) =>
      await touchAnnotatedThreads(args.db(), args.plugin, subject),
  };
}

export function createPluginAnnotations(args: {
  threadId: string;
  db: JuniorDatabase;
  plugin: string;
}): PluginAnnotations {
  return {
    async upsert(annotation) {
      await upsertPluginAnnotation(args.db, {
        annotation,
        threadId: args.threadId,
        plugin: args.plugin,
      });
    },
    async remove(kind, key) {
      await args.db
        .with(threadDetailTouch(args.db, [args.threadId]))
        .delete(juniorThreadAnnotations)
        .where(
          and(
            eq(juniorThreadAnnotations.threadId, args.threadId),
            eq(juniorThreadAnnotations.plugin, args.plugin),
            eq(juniorThreadAnnotations.kind, kind),
            eq(juniorThreadAnnotations.key, key),
          ),
        );
    },
    async list() {
      const rows = await args.db
        .select()
        .from(juniorThreadAnnotations)
        .where(
          and(
            eq(juniorThreadAnnotations.threadId, args.threadId),
            eq(juniorThreadAnnotations.plugin, args.plugin),
          ),
        )
        .orderBy(desc(juniorThreadAnnotations.updatedAt));
      return rows.flatMap((row) => annotationFromRow(row) ?? []);
    },
  };
}

export async function listObjectsCreatedInTurn(
  db: JuniorDatabase,
  turn: { turnId: string; since: Date },
): Promise<Array<{ title: string | null; url: string | null }>> {
  return await db
    .select({ title: table.title, url: table.url })
    .from(table)
    .innerJoin(juniorTurns, eq(juniorTurns.threadId, table.threadId))
    .where(
      and(
        eq(juniorTurns.id, turn.turnId),
        eq(table.kind, "object"),
        eq(table.action, "created"),
        gte(table.createdAt, turn.since),
      ),
    )
    .orderBy(asc(table.createdAt));
}

export async function listThreadAnnotations(
  db: JuniorDatabase,
  threadId: string,
): Promise<ThreadAnnotation[]> {
  const byThread = await listThreadAnnotationsById(db, [threadId]);
  return byThread.get(threadId) ?? [];
}

export async function listThreadAnnotationsById(
  db: JuniorDatabase,
  scope: ThreadSubtreeScope,
): Promise<Map<string, ThreadAnnotation[]>> {
  const byThread = new Map<string, ThreadAnnotation[]>();
  if (isEmptySubtreeScope(scope)) return byThread;

  const rows = await db
    .select({
      annotation: juniorThreadAnnotations,
      owner: threadSubtreeColumns.scopeThreadId,
    })
    .from(juniorThreadAnnotations)
    .innerJoin(
      threadSubtree(scope),
      eq(threadSubtreeColumns.threadId, juniorThreadAnnotations.threadId),
    )
    .orderBy(desc(juniorThreadAnnotations.updatedAt));

  const seen = new Set<string>();
  for (const { annotation: row, owner } of rows) {
    const annotation = annotationFromRow(row);
    if (!annotation) continue;
    const objectKey = JSON.stringify([owner, row.plugin, row.kind, row.key]);
    if (seen.has(objectKey)) continue;
    seen.add(objectKey);
    const current = byThread.get(owner);
    if (current) {
      current.push(annotation);
    } else {
      byThread.set(owner, [annotation]);
    }
  }
  return byThread;
}
