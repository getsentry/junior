import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PromptHistory } from "@sentry/junior-plugin-api";
import type { ThreadEvent } from "@/threads/history";
import { eventFromRow } from "@/threads/sql/history";
import { withSpan } from "@/chat/logging";
import { loadHistoryBaseRowsOfTypes } from "@/core/history/base";
import {
  HISTORY_REPLACEMENT_TYPES,
  isHistoryReplacementType,
} from "@/core/history/items";

export async function loadPluginPromptHistory(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: {
    threadId: string;
    pluginName: string;
  },
): Promise<PromptHistory> {
  return await withSpan(
    "plugin.prompt_history.load",
    "plugin.prompt_history.load",
    { threadId: args.threadId },
    async (setSpanAttributes) => {
      const eventStore = app.stores.events;
      const [replacement, current] = await Promise.all([
        eventStore.loadLatestEventOfTypes(args.threadId, [
          "compaction",
          "handoff",
        ]),
        eventStore.loadCurrentEventsOfTypes(args.threadId, [
          "turn_context",
          "history_base",
        ]),
      ]);
      const base = current.find((event) => event.data.type === "history_base");
      const inherited: ThreadEvent[] =
        base?.data.type === "history_base"
          ? (
              await loadHistoryBaseRowsOfTypes(app.sql, base.data, [
                "turn_context",
                ...HISTORY_REPLACEMENT_TYPES,
              ])
            ).map(eventFromRow)
          : [];
      const started =
        replacement ??
        inherited
          .filter((event) => isHistoryReplacementType(event.data.type))
          .at(-1);
      const contextEvents = [...inherited, ...current].filter(
        (event) => event.data.type === "turn_context",
      );
      const contexts = contextEvents.flatMap((event) =>
        event.data.type === "turn_context" &&
        event.data.pluginName === args.pluginName
          ? [
              {
                content: event.data.content,
                kind: event.data.kind,
                loadedAtMs: event.createdAtMs,
                version: event.data.version,
              },
            ]
          : [],
      );
      setSpanAttributes({
        "app.plugin.name": args.pluginName,
        "app.prompt_history.row.count": contextEvents.length,
        "app.prompt_history.context.count": contexts.length,
      });
      return {
        ...(started ? { startedAtMs: started.createdAtMs } : undefined),
        contexts,
      };
    },
  );
}
