import type { AppContext } from "@/app/context-types";
import type { ThreadAnnotation } from "@sentry/junior-plugin-api";

export async function loadAnnotationLabeler(
  app: Pick<AppContext, "config" | "plugins">,
): Promise<
  (
    annotation: Pick<ThreadAnnotation, "key" | "objectType" | "plugin"> & {
      url: string | null;
    },
  ) => string
> {
  const [{ annotationLabel }, { readObjectLinkTypes }] = await Promise.all([
    import("@/api/objects/live-annotations"),
    import("@/api/objects/resolve"),
  ]);
  const linkTypes = readObjectLinkTypes(app, app.plugins);
  return (annotation) => annotationLabel(app, annotation, linkTypes);
}
