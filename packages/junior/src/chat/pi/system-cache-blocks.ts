import type {
  SimpleStreamOptions,
  StreamFunction,
} from "@earendil-works/pi-ai/compat";
import { findTag } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { THREAD_CAPABILITY_SECTION_TAGS } from "@/chat/turn-context-tag";
import { splitSystemPrompt } from "@/core/prompt/system-messages";

const oneTextSystemSchema = z.looseObject({
  system: z.tuple([
    z.looseObject({ type: z.literal("text"), text: z.string() }),
  ]),
});

function moveThreadSections(split: { shared: string; thread: string }) {
  let shared = split.shared;
  const moved: string[] = [];
  for (const tag of THREAD_CAPABILITY_SECTION_TAGS) {
    const block = findTag(shared, tag);
    if (!block) continue;
    moved.push(shared.slice(block.start, block.end));
    shared = shared.slice(0, block.start).trimEnd() + shared.slice(block.end);
  }
  return { shared, thread: [split.thread, ...moved].join("\n\n") };
}

function withSystemCacheBlocks(payload: unknown): unknown {
  const parsed = oneTextSystemSchema.safeParse(payload);
  if (!parsed.success) return payload;
  const [block] = parsed.data.system;
  const found = splitSystemPrompt(block.text);
  if (!found) return payload;
  const split = moveThreadSections(found);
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
