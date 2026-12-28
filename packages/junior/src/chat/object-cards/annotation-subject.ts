import { and, eq, sql } from "drizzle-orm";
import type { ThreadAnnotationInput } from "@sentry/junior-plugin-api";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadAnnotations } from "@/db/schema";
import { pluginSubjectKind, type InboxItemSubject } from "@/db/subject";

export const CORE_ANNOTATION_PLUGIN = "junior";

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
