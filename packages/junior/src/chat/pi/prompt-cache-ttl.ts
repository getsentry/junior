const MINUTE_MS = 60_000;

export const CACHE_TTL_MS: Readonly<Record<string, number>> = {
  anthropic: 5 * MINUTE_MS,
  alibaba: 5 * MINUTE_MS,
  openai: 30 * MINUTE_MS,
};

export function providerCacheTtlMs(modelId: string): number | undefined {
  return CACHE_TTL_MS[modelId.split("/")[0] ?? ""];
}
