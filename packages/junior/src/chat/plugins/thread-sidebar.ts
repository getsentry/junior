import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { createPluginCache } from "@/chat/plugins/cache";
import {
  threadSidebarAnnotationSchema,
  type ThreadSidebarAnnotation,
  type LiveAnnotation,
} from "@sentry/junior-plugin-api";
import { logWarn } from "@/chat/logging";
import { createPluginLogger } from "@/chat/plugins/logging";
import { mapBounded } from "@/fan-out";

export async function listThreadSidebarAnnotations(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  threadIds: string[],
  annotationsByThread: Map<string, LiveAnnotation[]>,
): Promise<Record<string, ThreadSidebarAnnotation[]>> {
  const candidates = new Set(threadIds);
  const selected: Record<string, ThreadSidebarAnnotation[]> = {};
  const plugins = app.plugins;
  const customOwners = new Set(
    plugins
      .filter((plugin) => plugin.hooks?.threadSidebar)
      .map((plugin) => plugin.manifest.name),
  );
  for (const threadId of threadIds) {
    const objects = (annotationsByThread.get(threadId) ?? []).flatMap(
      (annotation) => {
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
      },
    );
    if (objects.length) selected[threadId] = objects;
  }
  const results = await mapBounded(plugins, async (plugin) => {
    const hook = plugin.hooks?.threadSidebar;
    if (!hook) return [];
    const annotationsByThreadId = Object.fromEntries(
      threadIds.flatMap((threadId) => {
        const annotations = (annotationsByThread.get(threadId) ?? []).filter(
          (annotation) => annotation.plugin === plugin.manifest.name,
        );
        return annotations.length > 0 ? [[threadId, annotations]] : [];
      }),
    );
    try {
      const result = await hook({
        annotationsByThreadId,
        threadIds,
        db: app.sql.db(),
        log: createPluginLogger(plugin.manifest.name),
        plugin: { name: plugin.manifest.name },
        cache: createPluginCache(app, plugin.manifest.name),
      });
      return Object.entries(result.annotationsByThreadId).flatMap(
        ([threadId, annotations]) => {
          if (!candidates.has(threadId)) return [];
          const parsed = threadSidebarAnnotationSchema
            .array()
            .safeParse(annotations);
          return parsed.success && parsed.data.length > 0
            ? [{ annotations: parsed.data, threadId }]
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
  for (const { annotations, threadId } of results.flat()) {
    selected[threadId] = [...(selected[threadId] ?? []), ...annotations];
  }
  return selected;
}
