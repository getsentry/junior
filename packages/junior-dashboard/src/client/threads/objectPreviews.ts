import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { createContext, useContext } from "react";

type Annotation = NonNullable<ThreadDetailReport["annotations"]>[number];

type ObjectPreviews = NonNullable<Annotation["previewImages"]>;

const NO_PREVIEWS: ObjectPreviews = [];

function objectKey(object: { key: string; plugin: string }): string {
  return `${object.plugin}\n${object.key}`;
}

export function objectPreviewsFromAnnotations(
  annotations: ThreadDetailReport["annotations"],
): ReadonlyMap<string, ObjectPreviews> {
  const previews = new Map<string, ObjectPreviews>();
  for (const annotation of annotations ?? []) {
    const key = objectKey(annotation);
    if (!previews.has(key) && annotation.previewImages?.length) {
      previews.set(key, annotation.previewImages);
    }
  }
  return previews;
}

export const ObjectPreviewsContext = createContext<
  ReadonlyMap<string, ObjectPreviews>
>(new Map());

export function useObjectPreviews(object: {
  key: string;
  plugin: string;
}): ObjectPreviews {
  return (
    useContext(ObjectPreviewsContext).get(objectKey(object)) ?? NO_PREVIEWS
  );
}
