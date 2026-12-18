import type { AppContext } from "@/app/context-types";
import type { ObjectLinkApp } from "@/api/objects/link-types";
import {
  objectPresentation,
  type ThreadAnnotation,
  type LiveAnnotation,
  type User,
} from "@sentry/junior-plugin-api";
import { annotationSubject } from "@/chat/plugins/annotations";
import type { ObjectLinkRead } from "./link-types";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { readObjectLinkTypes } from "./resolve";
import {
  ownerLinkLabel,
  resolveObjectCards,
  type ObjectCardView,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "./subject-cards";

export type AnnotationFallback = "label" | "title";

export function annotationLabel(
  app: Pick<AppContext, "config" | "plugins">,
  annotation: Pick<ThreadAnnotation, "key" | "objectType" | "plugin"> & {
    url: string | null;
  },
  linkTypes = readObjectLinkTypes(app, app.plugins),
): string {
  return (
    ownerLinkLabel(app, annotation.plugin, annotation.url, linkTypes) ??
    (annotation.objectType
      ? objectPresentation({ objectType: annotation.objectType }).label
      : annotation.key)
  );
}

function liveAnnotation(
  app: Pick<AppContext, "config" | "plugins">,
  annotation: ThreadAnnotation,
  view: ObjectCardView | undefined,
  fallback: AnnotationFallback,
): LiveAnnotation {
  const { createdAt, key, objectType, plugin, updatedAt } = annotation;
  if (view?.object) {
    const {
      plugin: _plugin,
      key: _key,
      subject: _subject,
      ...card
    } = view.object;
    return {
      ...card,
      key,
      ...(annotation.kind === "object" && annotation.subject
        ? { subject: annotation.subject }
        : undefined),
      plugin,
      createdAt,
      updatedAt,
    };
  }
  const url = view?.url ?? annotation.url;
  const label = view?.label ?? annotationLabel(app, { ...annotation, url });
  if (fallback === "title" && annotation.kind === "object") {
    return {
      kind: "object",
      key,
      label,
      objectType: annotation.objectType,
      plugin,
      ...(annotation.subject ? { subject: annotation.subject } : undefined),
      title: annotation.title,
      url,
      createdAt,
      updatedAt,
    };
  }
  return {
    kind: "resource_link",
    key,
    label,
    ...(objectType ? { objectType } : undefined),
    plugin,
    url,
    createdAt,
    updatedAt,
  };
}

export async function readLiveAnnotations(
  app: ObjectLinkApp,
  viewer: User | undefined,
  annotations: readonly ThreadAnnotation[],
  fallback: AnnotationFallback = "label",
  mode: Pick<ObjectLinkRead, "cacheOnly"> = {},
): Promise<LiveAnnotation[]> {
  const views = await resolveObjectCards(
    app,
    viewer,
    annotations.map((annotation) => {
      if (!annotation.objectType) return {};
      const subject = annotationSubject(annotation.plugin, annotation);
      return {
        owner: { objectType: annotation.objectType, plugin: annotation.plugin },
        ...(subject ? { subject } : undefined),
        url: annotation.url,
      };
    }),
    mode,
  );
  return annotations.map((annotation, index) =>
    liveAnnotation(app, annotation, views[index], fallback),
  );
}

export async function readLiveAnnotationsById(
  app: ObjectLinkApp,
  viewer: User | undefined,
  byThread: ReadonlyMap<string, readonly ThreadAnnotation[]>,
): Promise<Map<string, LiveAnnotation[]>> {
  const entries = [...byThread];
  const live = await readLiveAnnotations(
    app,
    viewer,
    entries.flatMap(([, annotations]) => annotations),
    "title",
    { cacheOnly: true },
  );
  let offset = 0;
  return new Map(
    entries.map(([threadId, annotations]) => {
      const slice = live.slice(offset, offset + annotations.length);
      offset += annotations.length;
      return [threadId, slice];
    }),
  );
}
