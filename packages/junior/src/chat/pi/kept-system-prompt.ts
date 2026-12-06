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

async function keptSystemPrompt(
  app: Pick<AppContext, "state">,
  key: string,
  ttlMs: number,
  current: string,
): Promise<string> {
  const stored = await app.state.get(key);
  const kept =
    typeof stored === "string"
      ? (await zstdDecompress(Buffer.from(stored, "base64"))).toString()
      : current;
  const compressed = await zstdCompress(Buffer.from(kept), ZSTD_PARAMS);
  await app.state.set(key, compressed.toString("base64"), ttlMs);
  return kept;
}

/**
 * Wrap `stream` so a request sends the system prompt that its model session
 * keeps for its history, and keeps it for one more cache TTL. A request
 * without a session, a history, or a fixed cache TTL passes through.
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
        const systemPrompt = await keptSystemPrompt(
          app,
          keptKey(sessionId, head),
          ttlMs,
          current,
        ).catch((error: unknown) => {
          // A failure only loses the kept prompt, as a cold cache does.
          logWarn("model.kept_system_prompt.failed", {
            "exception.message":
              error instanceof Error ? error.message : String(error),
          });
          return current;
        });
        return stream(model, { ...context, systemPrompt }, options);
      },
      undefined,
      options?.signal,
    );
  };
}
