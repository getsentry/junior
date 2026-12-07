/**
 * Every model request of the app sends the system prompt that its model
 * session keeps for its history while the provider cache is warm, so a
 * deployment does not rewrite that cache. The first message names the
 * history: compaction replaces it, and a fork shares its source's.
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  constants as zlibConstants,
  zstdCompress as zstdCompressCallback,
  zstdDecompress as zstdDecompressCallback,
} from "node:zlib";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai/compat";
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { providerCacheTtlMs } from "./prompt-cache-ttl";
import type { ModelStream } from "./model-streams";

const zstdCompress = promisify(zstdCompressCallback);
const zstdDecompress = promisify(zstdDecompressCallback);
const ZSTD_PARAMS = {
  params: { [zlibConstants.ZSTD_c_compressionLevel]: 1 },
};

const keptKey = (sessionId: string, head: string) =>
  `junior:kept_system_prompt:${sessionId}:${head}`;

function logFailure(error: unknown) {
  // A failure only loses the kept prompt, as a cold cache does.
  logWarn("model.kept_system_prompt.failed", {
    "exception.message": error instanceof Error ? error.message : String(error),
  });
}

async function readKept(
  app: Pick<AppContext, "state">,
  key: string,
): Promise<string | undefined> {
  const stored = await app.state.get(key);
  return typeof stored === "string"
    ? (await zstdDecompress(Buffer.from(stored, "base64"))).toString()
    : undefined;
}

async function writeKept(
  app: Pick<AppContext, "state">,
  key: string,
  ttlMs: number,
  systemPrompt: string,
): Promise<void> {
  const compressed = await zstdCompress(Buffer.from(systemPrompt), ZSTD_PARAMS);
  await app.state.set(key, compressed.toString("base64"), ttlMs);
}

// Only an answered request read or wrote the provider cache, so only it
// keeps the prompt. A failed one leaves a cold cache cold.
async function* keepWhenAnswered(
  events: AsyncIterable<AssistantMessageEvent>,
  keep: () => Promise<void>,
): AsyncIterable<AssistantMessageEvent> {
  for await (const event of events) {
    if (event.type === "done") await keep().catch(logFailure);
    yield event;
  }
}

/**
 * Wrap `stream` so a request sends the system prompt that its model session
 * keeps for its history. An answered request keeps it for one more cache
 * TTL. A request without a session, a history, or a fixed TTL passes through.
 */
export function withKeptSystemPrompt(
  app: Pick<AppContext, "state">,
  stream: ModelStream,
): ModelStream {
  return (model, context, options) => {
    const ttlMs = providerCacheTtlMs(model.id);
    const sessionId = options?.sessionId;
    const [first] = context.messages;
    if (!ttlMs || !sessionId || !first || context.systemPrompt === undefined) {
      return stream(model, context, options);
    }
    const current = context.systemPrompt;
    const head = createHash("sha256")
      .update(JSON.stringify(first))
      .digest("hex");
    return lazyStream(
      model,
      async () => {
        const key = keptKey(sessionId, head);
        const systemPrompt =
          (await readKept(app, key).catch(logFailure)) ?? current;
        return keepWhenAnswered(
          stream(model, { ...context, systemPrompt }, options),
          () => writeKept(app, key, ttlMs, systemPrompt),
        );
      },
      undefined,
      options?.signal,
    );
  };
}
