import { untilAborted } from "@sentry/junior-plugin-api";
import type { GitHubAppPermissions } from "./permissions.js";

export interface InstallationToken {
  expiresAtMs: number;
  token: string;
}

export type InstallationTokens = Map<string, Promise<InstallationToken>>;

const REUSE_BUFFER_MS = 5 * 60 * 1000;

export async function reuseInstallationToken(
  tokens: InstallationTokens,
  scope: {
    permissions?: GitHubAppPermissions | undefined;
    repositories?: string[] | undefined;
    repositoryIds?: number[] | undefined;
    signal?: AbortSignal | undefined;
  },
  mint: () => Promise<InstallationToken>,
): Promise<InstallationToken> {
  const key = JSON.stringify([
    scope.permissions ?? null,
    scope.repositories ?? null,
    scope.repositoryIds ?? null,
  ]);
  const pending = tokens.get(key);
  const reused =
    pending &&
    (await untilAborted(
      pending.catch(() => undefined),
      scope.signal,
    ));
  if (reused && reused.expiresAtMs - REUSE_BUFFER_MS > Date.now()) {
    return reused;
  }
  const minted = mint();
  tokens.set(key, minted);
  minted.catch(() => {
    if (tokens.get(key) === minted) tokens.delete(key);
  });
  return await untilAborted(minted, scope.signal);
}
