import type { AppContext } from "@/app/context-types";
import {
  annotatedObjectSchema,
  type AnnotatedObject,
  type OwnedObjectAnnotation,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { loadAnnotationLabeler } from "@/threads/annotation-labels";
import {
  ANNOTATION_SUBJECT_KINDS,
  CORE_ANNOTATION_PLUGIN,
  createPluginAnnotations,
  upsertPluginAnnotation,
} from "@/chat/plugins/annotations";

// A plugin names its objects with the subject kinds that it registers for
// the Inbox, so an Annotation and an Inbox item about one object match.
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

/**
 * Save object annotations, and return each object with the label that its
 * plugin makes, for the tool result and its Message cards.
 */
export async function saveObjectAnnotations(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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
      conversationId: threadId,
      plugin,
      db,
    });
    /* oxlint-disable no-await-in-loop -- Writes share one transaction. */
    for (const { action, ...annotation } of annotations) {
      await upsertPluginAnnotation(db, {
        action,
        annotation,
        conversationId: threadId,
        plugin,
      });
      // Replace a legacy link for the same object without changing other annotations.
      await store.remove("resource_link", annotation.key);
    }
    /* oxlint-enable no-await-in-loop */
  });
  const label = await loadAnnotationLabeler(app);
  return annotations.map(({ action: _action, ...annotation }) => ({
    ...annotation,
    label: label({ ...annotation, plugin }),
    plugin,
  }));
}

/**
 * Refuse the Annotations of a read-only tool. An Annotation marks an object
 * that the Conversation created, changed, or deleted. Looking up an object
 * does not link it.
 */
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

/** Save the annotations of a plugin tool result and attach their cards. */
export async function annotateToolResult(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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
