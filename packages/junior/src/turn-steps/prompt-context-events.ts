// The plugin prompt contexts of a core Turn context, stored as main's
// `turn_context` events (src/chat/conversations/projection.ts:499). Main's
// loadPluginPromptHistory (src/chat/plugins/prompt-history.ts) reads them,
// with the latest compaction as the start, for a plugin's userPrompt hook
// (src/chat/plugins/hooks/context.ts:141), such as Memory recall.
import { createHash } from "node:crypto";
import { conversationEventDataSchema } from "@/chat/conversations/history";
import { encodeEventPayload } from "@/chat/conversations/sql/history";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import type { HostEvent } from "@/core/history/write";

/**
 * The `turn_context` events of one Turn context's plugin contexts. A key
 * names the plugin, kind, version and content, so a later step of the Turn
 * stores a context again only when it is new or changed.
 */
export function promptContextEvents(
  turnId: string,
  contexts: readonly PluginTurnContext[],
): HostEvent[] {
  return contexts.map(({ pluginName, kind, version, content, loadedAtMs }) => {
    const encoded = encodeEventPayload(
      conversationEventDataSchema.parse({
        type: "turn_context",
        turnId,
        pluginName,
        kind,
        version,
        content,
      }),
    );
    const digest = createHash("sha256")
      .update(JSON.stringify(content))
      .digest("hex")
      .slice(0, 16);
    return {
      type: "turn_context",
      ...encoded,
      idempotencyKey: `turn:${turnId}:context:${pluginName}:${kind}:${version}:${digest}`,
      createdAtMs: loadedAtMs,
    };
  });
}
