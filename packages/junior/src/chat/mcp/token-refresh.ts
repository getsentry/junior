import type { AppContext } from "@/app/context-types";
import { fenceLock, withLock } from "@/chat/state/locks";
import {
  getMcpStoredOAuthCredentials,
  putMcpStoredOAuthCredentials,
} from "./auth-store";

const REFRESH_LOCK_TTL_MS = 30_000;
const REFRESH_WAIT_MS = 30_000;

export interface McpLoginOwner {
  provider: string;
  userId: string;
}

function refreshTokenOf(body: unknown): string | undefined {
  const params =
    body instanceof URLSearchParams
      ? body
      : typeof body === "string"
        ? new URLSearchParams(body)
        : undefined;
  return params?.get("grant_type") === "refresh_token"
    ? (params.get("refresh_token") ?? undefined)
    : undefined;
}

export function serializeMcpTokenRefresh(
  app: Pick<AppContext, "config" | "sql" | "state">,
  owner: () => Promise<McpLoginOwner>,
  fetchFn: typeof fetch = globalThis.fetch,
): typeof fetch {
  let sentAccessToken: string | undefined;
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const sentRefreshToken = refreshTokenOf(init?.body);
    if (!sentRefreshToken) {
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization) {
        sentAccessToken = authorization.replace(/^Bearer\s+/i, "");
      }
      return await fetchFn(input, init);
    }
    const { provider, userId } = await owner();
    const state = app.state;
    await state.connect();
    const attempt = await withLock(
      state,
      `mcp-oauth-refresh:${userId}:${provider}`,
      async (lock) => {
        const stored = await getMcpStoredOAuthCredentials(
          app,
          userId,
          provider,
        );
        const current = stored?.tokens;
        if (!current) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        if (
          (current.refresh_token &&
            current.refresh_token !== sentRefreshToken) ||
          (sentAccessToken && current.access_token !== sentAccessToken)
        ) {
          return Response.json(current);
        }
        const response = await fetchFn(input, init);
        if (!response.ok) return response;
        const tokens = (await response.clone().json()) as Record<
          string,
          unknown
        >;
        if (typeof tokens["access_token"] !== "string") return response;
        await fenceLock(state, lock, REFRESH_LOCK_TTL_MS);
        await putMcpStoredOAuthCredentials(app, userId, provider, {
          ...stored,
          tokens: {
            ...current,
            ...tokens,
            refresh_token:
              typeof tokens["refresh_token"] === "string"
                ? tokens["refresh_token"]
                : sentRefreshToken,
          },
        });
        if (tokens["scope"] === undefined && current.scope !== undefined) {
          return Response.json({ ...tokens, scope: current.scope });
        }
        return response;
      },
      { keepAlive: true, ttlMs: REFRESH_LOCK_TTL_MS, waitMs: REFRESH_WAIT_MS },
    );
    if (!attempt.acquired) {
      throw new Error(
        `Timed out waiting for the ${provider} MCP token refresh`,
      );
    }
    return attempt.value;
  };
}
