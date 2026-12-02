// The response timing of a `gen_ai.chat` span. The host gives the span's
// other attributes.
import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { SpanAttributes } from "@/core/telemetry";

// Stream events that carry no model content. A content block's start event
// counts as content: it arrives when the model starts that block.
const NON_CONTENT_EVENT_TYPES = new Set(["start", "done", "error"]);

/**
 * Records when the first stream event and the first content event of a
 * response arrive. A request that fails before any event records
 * `gen_ai.response.streaming: false` and no timing.
 */
export function responseTiming(requestStartedAtMs: number): {
  observe: (event: AssistantMessageEvent) => void;
  attributes: () => SpanAttributes;
} {
  let firstByteAtMs: number | undefined;
  let firstToken: { type: string; receivedAtMs: number } | undefined;
  return {
    observe: (event) => {
      if (firstByteAtMs === undefined && event.type !== "error") {
        firstByteAtMs = Date.now();
      }
      if (!firstToken && !NON_CONTENT_EVENT_TYPES.has(event.type)) {
        firstToken = { type: event.type, receivedAtMs: Date.now() };
      }
    },
    attributes: () =>
      firstByteAtMs === undefined
        ? { "gen_ai.response.streaming": false }
        : {
            "gen_ai.response.streaming": true,
            "app.ai.time_to_first_byte_ms": firstByteAtMs - requestStartedAtMs,
            ...(firstToken
              ? {
                  "gen_ai.response.time_to_first_chunk":
                    (firstToken.receivedAtMs - requestStartedAtMs) / 1000,
                  "app.ai.first_token_type": firstToken.type,
                }
              : undefined),
          },
  };
}
