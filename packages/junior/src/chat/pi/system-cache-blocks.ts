import type {
  SimpleStreamOptions,
  StreamFunction,
} from "@earendil-works/pi-ai/compat";
import * as z from "zod";
import { splitSystemPrompt } from "@/core/prompt/system-messages";

const oneTextSystemSchema = z.looseObject({
  system: z.tuple([
    z.looseObject({ type: z.literal("text"), text: z.string() }),
  ]),
});

function withSystemCacheBlocks(payload: unknown): unknown {
  const parsed = oneTextSystemSchema.safeParse(payload);
  if (!parsed.success) return payload;
  const [block] = parsed.data.system;
  const split = splitSystemPrompt(block.text);
  if (!split) return payload;
  return {
    ...parsed.data,
    system: [
      { ...block, text: split.shared },
      { ...block, text: split.thread },
    ],
  };
}

export function withSharedSystemCache(
  base: StreamFunction<"anthropic-messages", SimpleStreamOptions>,
): StreamFunction<"anthropic-messages", SimpleStreamOptions> {
  return (model, context, options) =>
    base(model, context, {
      ...options,
      onPayload: async (payload, payloadModel) =>
        withSystemCacheBlocks(
          (await options?.onPayload?.(payload, payloadModel)) ?? payload,
        ),
    });
}
