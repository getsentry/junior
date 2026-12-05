import type { AppContext } from "@/app/context-types";
import type { PromptHistory } from "@sentry/junior-plugin-api";
import type { ConversationEvent } from "@/chat/conversations/history";
import { eventFromRow } from "@/chat/conversations/sql/history";
import { withSpan } from "@/chat/logging";
import { loadHistoryBaseRowsOfTypes } from "@/core/history/base";
import {
  HISTORY_REPLACEMENT_TYPES,
  isHistoryReplacementType,
} from "@/core/history/items";

/**
 * Load one plugin's prompt contexts in the model history that the next
 * prompt replays. Turn contexts of older History versions are no longer in
 * the model's context. A fork's History base adds the contexts that it
 * inherits, until the fork's first History replacement.
 *
 * Span `plugin.prompt_history.load` times the read.
 * `app.prompt_history.row.count` counts the Turn context rows read, for
 * every plugin, and `app.prompt_history.context.count` counts the contexts
 * returned to this plugin.
 */
export async function loadPluginPromptHistory(
  app: Pick<AppContext, "sql" | "stores">,
  args: {
    conversationId: string;
    pluginName: string;
  },
): Promise<PromptHistory> {
  return await withSpan(
    "plugin.prompt_history.load",
    "plugin.prompt_history.load",
    { conversationId: args.conversationId },
    async (setSpanAttributes) => {
      const eventStore = app.stores.events;
      const [replacement, current] = await Promise.all([
        // Retired handoff rows also start a History version.
        eventStore.loadLatestEventOfTypes(args.conversationId, [
          "compaction",
          "handoff",
        ]),
        eventStore.loadCurrentEventsOfTypes(args.conversationId, [
          "turn_context",
          "history_base",
        ]),
      ]);
      const base = current.find((event) => event.data.type === "history_base");
      const inherited: ConversationEvent[] =
        base?.data.type === "history_base"
          ? (
              await loadHistoryBaseRowsOfTypes(app.sql, base.data, [
                "turn_context",
                ...HISTORY_REPLACEMENT_TYPES,
              ])
            ).map(eventFromRow)
          : [];
      // A base is only in a fork's first History version, so the inherited
      // replacement starts the history only when the fork has none.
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
