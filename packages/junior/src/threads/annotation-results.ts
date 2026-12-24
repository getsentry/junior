import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  annotatedObjectSchema,
  type AnnotatedObject,
  type OwnedObjectAnnotation,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { createAnnotationLabeler } from "@/threads/annotation-labels";
import {
  ANNOTATION_SUBJECT_KINDS,
  createPluginAnnotations,
  upsertPluginAnnotation,
} from "@/threads/annotations";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/object-cards/annotation-subject";

function assertSubjectKind(
  plugin: string,
  annotation: AnnotatedObject,
  plugins: readonly PluginRegistration[],
): void {
  const kind = annotation.subject?.kind;
  if (kind === undefined) return;
  const known =
    plugin === CORE_ANNOTATION_PLUGIN
      ? Object.values<string>(ANNOTATION_SUBJECT_KINDS).includes(kind)
      : plugins.some(
          (registration) =>
            registration.manifest.name === plugin &&
            registration.inboxSubjects?.some(
              (subject) => subject.kind === kind,
            ),
        );
  if (!known) {
    throw new Error(
      `${plugin} returned an object Annotation with subject kind "${kind}", which it does not register in inboxSubjects.`,
    );
  }
}

export async function saveObjectAnnotations(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  plugin: string,
  value: unknown,
): Promise<OwnedObjectAnnotation[]> {
  const annotations = annotatedObjectSchema.array().parse(value);
  const plugins = app.plugins;
  for (const annotation of annotations) {
    assertSubjectKind(plugin, annotation, plugins);
  }
  await app.sql.db().transaction(async (db) => {
    const store = createPluginAnnotations({
      threadId,
      plugin,
      db,
    });
    /* oxlint-disable no-await-in-loop -- Writes share one transaction. */
    for (const { action, ...annotation } of annotations) {
      await upsertPluginAnnotation(db, {
        action,
        annotation,
        threadId,
        plugin,
      });
      await store.remove("resource_link", annotation.key);
    }
    /* oxlint-enable no-await-in-loop */
  });
  const label = createAnnotationLabeler(app);
  return annotations.map(({ action: _action, ...annotation }) => ({
    ...annotation,
    label: label({ ...annotation, plugin }),
    plugin,
  }));
}

export function assertToolChangesObjects(
  plugin: string,
  readOnly: boolean,
): void {
  if (readOnly) {
    throw new Error(
      `Read-only ${plugin} tool returned objectAnnotations. Return them only from tools that change the object.`,
    );
  }
}

export async function annotateToolResult(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  plugin: string,
  result: unknown,
  options: { readOnly: boolean },
): Promise<unknown> {
  if (typeof result !== "object" || result === null) return result;
  if ("isError" in result && result.isError === true) return result;
  const details =
    "details" in result &&
    typeof result.details === "object" &&
    result.details !== null
      ? result.details
      : result;
  if (
    ("timed_out" in details && details.timed_out === true) ||
    ("isError" in details && details.isError === true) ||
    !("objectAnnotations" in details) ||
    !Array.isArray(details.objectAnnotations)
  )
    return result;
  assertToolChangesObjects(plugin, options.readOnly);
  const cards = await saveObjectAnnotations(
    app,
    threadId,
    plugin,
    details.objectAnnotations,
  );
  const { objectAnnotations: _annotations, ...rest } = details;
  const annotated = { ...rest, objectCards: cards };
  if (details !== result) return { ...result, details: annotated };
  return annotated;
}
