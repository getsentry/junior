import {
  ACP_CONNECTION_COOKIE,
  credentialSchema,
  ACP_DEFAULT_ACCESS_MS,
  ACP_REFRESH_COOKIE,
  ACP_REFRESH_METHOD,
} from "../../api/acp/connection";
import * as z from "zod";
import type { StoredAcpConnection } from "./connection-store";

const initializeResultSchema = z.record(z.string(), z.unknown());

export function accessCookie(response: Response) {
  const cookies = response.headers.getSetCookie();
  const access = cookies.find((value) =>
    value.startsWith(ACP_CONNECTION_COOKIE + "="),
  );
  if (!access) throw new Error("The server returned no ACP access cookie");
  const seconds = access.match(/;\s*Max-Age=(\d+)(?:;|$)/i)?.[1];
  return {
    cookie: access.split(";", 1)[0] ?? access,
    expiresAtMs:
      Date.now() + (seconds ? Number(seconds) * 1000 : ACP_DEFAULT_ACCESS_MS),
  };
}

export async function refreshConnection(
  url: string,
  stored: StoredAcpConnection,
  fetchImpl: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<StoredAcpConnection | undefined> {
  if (!stored.refreshToken) return;
  const response = await fetchImpl(url, {
    method: "POST",
    signal,
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "Acp-Connection-Id": stored.connectionId,
      Cookie: `${ACP_REFRESH_COOKIE}=${stored.refreshToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method: ACP_REFRESH_METHOD }),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.status === 401 || response.status === 404) return;
  if (!response.ok)
    throw new Error(`ACP refresh returned HTTP ${response.status}`);
  const rotated = rotatedConnection(stored, response);
  const initializeResult = initializeResultSchema.safeParse(body);
  return initializeResult.success
    ? { ...rotated, initializeResult: initializeResult.data }
    : rotated;
}

export function rotatedConnection(
  stored: StoredAcpConnection,
  response: Response,
): StoredAcpConnection {
  const refreshToken = credentialSchema.safeParse(
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith(ACP_REFRESH_COOKIE + "="))
      ?.split(";", 1)[0]
      ?.slice(ACP_REFRESH_COOKIE.length + 1),
  );
  const access = accessCookie(response);
  if (!refreshToken.success)
    throw new Error("ACP refresh returned incomplete credentials");
  return { ...stored, ...access, refreshToken: refreshToken.data };
}

export async function revokeConnection(
  url: string,
  stored: StoredAcpConnection,
  fetchImpl: typeof globalThis.fetch,
) {
  const response = await fetchImpl(url, {
    method: "DELETE",
    redirect: "error",
    headers: {
      "Acp-Connection-Id": stored.connectionId,
      Cookie: stored.refreshToken
        ? `${stored.cookie}; ${ACP_REFRESH_COOKIE}=${stored.refreshToken}`
        : stored.cookie,
    },
  });
  await response.body?.cancel();
  if (!response.ok && response.status !== 401 && response.status !== 404) {
    throw new Error(`ACP logout returned HTTP ${response.status}`);
  }
}
