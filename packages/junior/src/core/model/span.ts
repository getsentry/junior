import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { SpanAttributes } from "@/core/telemetry";

const NON_CONTENT_EVENT_TYPES = new Set(["start", "done", "error"]);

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
