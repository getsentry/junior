import type { ThreadAnnotation } from "@sentry/junior-plugin-api";
import type { LinkTypesApp } from "@/chat/object-cards/link-types";
import { annotationLabel } from "@/chat/object-cards/live-annotations";
import { readObjectLinkTypes } from "@/chat/object-cards/resolve";

export function createAnnotationLabeler(app: LinkTypesApp): (
  annotation: Pick<ThreadAnnotation, "key" | "objectType" | "plugin"> & {
    url: string | null;
  },
) => string {
  const linkTypes = readObjectLinkTypes(app);
  return (annotation) => annotationLabel(app, annotation, linkTypes);
}
