import type { PluginHttpCache } from "@sentry/junior-plugin-api";

export type GitHubResponses = (
  url: string,
  send: (headers: Record<string, string>) => Promise<Response>,
) => Promise<Response>;

export function installationResponses(
  cache: PluginHttpCache,
  installationId: () => string | undefined,
): GitHubResponses {
  return async (url, send) =>
    await cache.fetch({
      scope: `installation:${installationId() ?? ""}`,
      ttlMs: 0,
      url,
      send,
    });
}
