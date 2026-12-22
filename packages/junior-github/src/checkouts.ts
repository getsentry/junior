import type { PluginCache } from "@sentry/junior-plugin-api";

const CHECKOUTS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CHECKOUTS = 20;

function checkoutsKey(threadId: string): string {
  return `checkouts:${threadId}`;
}

export async function recordCheckout(
  cache: Pick<PluginCache, "update">,
  threadId: string,
  repo: string,
): Promise<void> {
  await cache.update<string[]>(checkoutsKey(threadId), (current = []) => ({
    ttlMs: CHECKOUTS_TTL_MS,
    value: [
      repo,
      ...current.filter((other) => other.toLowerCase() !== repo.toLowerCase()),
    ].slice(0, MAX_CHECKOUTS),
  }));
}

export async function readCheckouts(
  cache: Pick<PluginCache, "getMany">,
  threadIds: readonly string[],
): Promise<string[][]> {
  try {
    const checkouts = await cache.getMany<string[]>(
      threadIds.map(checkoutsKey),
    );
    return checkouts.map((repos) => repos ?? []);
  } catch {
    return [];
  }
}
