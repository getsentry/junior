import { createHash } from "node:crypto";
import { threadEventDataSchema } from "@/threads/history";
import { encodeEventPayload } from "@/threads/sql/history";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import type { HostEvent } from "@/core/history/write";

export function promptContextEvents(
  turnId: string,
  contexts: readonly PluginTurnContext[],
): HostEvent[] {
  return contexts.map(({ pluginName, kind, version, content, loadedAtMs }) => {
    const encoded = encodeEventPayload(
      threadEventDataSchema.parse({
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
