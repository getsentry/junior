import type { AppContext } from "@/app/context-types";
import { createPluginCache } from "@/chat/plugins/cache";
import {
  threadSidebarAnnotationSchema,
  type ThreadSidebarAnnotation,
  type LiveAnnotation,
} from "@sentry/junior-plugin-api";
import { logWarn } from "@/chat/logging";
import { createPluginLogger } from "@/chat/plugins/logging";
import { mapBounded } from "@/fan-out";

/** Show native objects by default and let plugins select compact sidebar labels. */
export async function listThreadSidebarAnnotations(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  conversationIds: string[],
  annotationsByConversation: Map<string, LiveAnnotation[]>,
): Promise<Record<string, ThreadSidebarAnnotation[]>> {
  const candidates = new Set(conversationIds);
  const selected: Record<string, ThreadSidebarAnnotation[]> = {};
  const plugins = app.plugins;
  const customOwners = new Set(
    plugins
      .filter((plugin) => plugin.hooks?.threadSidebar)
      .map((plugin) => plugin.manifest.name),
  );
  for (const conversationId of conversationIds) {
    const objects = (
      annotationsByConversation.get(conversationId) ?? []
    ).flatMap((annotation) => {
      if (customOwners.has(annotation.plugin) || !annotation.objectType)
        return [];
      return [
        {
          key: annotation.key,
          label: annotation.label,
          objectType:
            annotation.objectType === "item" &&
            annotation.kind === "object" &&
            annotation.facts?.type === "deployment"
              ? ("deployment" as const)
              : annotation.objectType,
          ...(annotation.kind === "object" && annotation.status
            ? { status: annotation.status }
            : undefined),
        },
      ];
    });
    if (objects.length) selected[conversationId] = objects;
  }
  // Run the hooks at once, then add their annotations in plugin order.
  const results = await mapBounded(plugins, async (plugin) => {
    const hook = plugin.hooks?.threadSidebar;
    if (!hook) return [];
    const annotationsByThreadId = Object.fromEntries(
      conversationIds.flatMap((conversationId) => {
        const annotations = (
          annotationsByConversation.get(conversationId) ?? []
        ).filter((annotation) => annotation.plugin === plugin.manifest.name);
        return annotations.length > 0 ? [[conversationId, annotations]] : [];
      }),
    );
    try {
      const result = await hook({
        annotationsByThreadId,
        threadIds: conversationIds,
        db: app.sql.db(),
        log: createPluginLogger(plugin.manifest.name),
        plugin: { name: plugin.manifest.name },
        cache: createPluginCache(app, plugin.manifest.name),
      });
      return Object.entries(result.annotationsByThreadId).flatMap(
        ([conversationId, annotations]) => {
          if (!candidates.has(conversationId)) return [];
          const parsed = threadSidebarAnnotationSchema
            .array()
            .safeParse(annotations);
          return parsed.success && parsed.data.length > 0
            ? [{ annotations: parsed.data, conversationId }]
            : [];
        },
      );
    } catch (error) {
      logWarn("plugin.conversation_sidebar.hook.failed", {
        "app.plugin.name": plugin.manifest.name,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  });
  for (const { annotations, conversationId } of results.flat()) {
    selected[conversationId] = [
      ...(selected[conversationId] ?? []),
      ...annotations,
    ];
  }
  return selected;
}
