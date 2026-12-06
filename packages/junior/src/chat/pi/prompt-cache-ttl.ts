// How long the prompt cache of each provider lives after a write or a read.
// The TTLs come from models.dev `cache.explicit.ttl`. Check them when a
// provider or model family is added.
const MINUTE_MS = 60_000;

/** The cache TTL of each provider that has a fixed one, by provider id. */
export const CACHE_TTL_MS: Readonly<Record<string, number>> = {
  anthropic: 5 * MINUTE_MS,
  alibaba: 5 * MINUTE_MS,
  openai: 30 * MINUTE_MS,
};

/** Return the cache TTL of the model's provider, when it has a fixed one. */
export function providerCacheTtlMs(modelId: string): number | undefined {
  return CACHE_TTL_MS[modelId.split("/")[0] ?? ""];
}
