import { randomUUID, timingSafeEqual } from "node:crypto";
import { userSchema, type User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import {
  ACP_ACCESS_MS,
  ACP_CONNECTION_COOKIE,
  ACP_DEFAULT_ACCESS_MS,
  ACP_REFRESH_COOKIE,
  ACP_REFRESH_IDLE_MS,
  credentialHash,
  credentialHashSchema,
  newCredential,
} from "./connection";
import type { AcpLock, AcpState } from "./state";

const connectionSchema = z.strictObject({
  credentialHash: credentialHashSchema,
  nonce: z.string().min(1),
  user: userSchema.optional(),
});
export type AcpConnection = z.output<typeof connectionSchema>;

const grantSchema = z.strictObject({
  email: z.string().min(1),
  userId: z.string().min(1),
  nonce: z.string().min(1),
  refreshHash: credentialHashSchema,
  previousHash: credentialHashSchema.optional(),
  expiresAtMs: z.number().int().positive(),
});

export function connectionKey(id: string): string {
  return `junior:acp:v1:connection:${id}`;
}

function grantKey(id: string): string {
  return `${connectionKey(id)}:refresh`;
}

async function locked<T>(
  state: AcpState,
  id: string,
  run: (lock: AcpLock) => Promise<T>,
): Promise<T> {
  const result = await withLock(state, `${connectionKey(id)}:lock`, run, {
    keepAlive: true,
    ttlMs: MUTATION_LOCK_TTL_MS,
    waitMs: 5_000,
  });
  if (!result.acquired)
    throw new Error("Timed out acquiring ACP connection control");
  return result.value;
}

export async function readAcpConnection(
  state: AcpState,
  id: string,
): Promise<AcpConnection | undefined> {
  const value = await state.get(connectionKey(id));
  return value === null || value === undefined
    ? undefined
    : connectionSchema.parse(value);
}

async function readGrant(state: AcpState, id: string) {
  const value = await state.get(grantKey(id));
  if (value === null || value === undefined) return;
  const grant = grantSchema.parse(value);
  return grant.expiresAtMs > Date.now() ? grant : undefined;
}

function cookie(request: Request, name: string, value: string, ttl: number) {
  return [
    `${name}=${value}`,
    "Path=/api/acp",
    "HttpOnly",
    "SameSite=Strict",
    ...(new URL(request.url).protocol === "https:" ? ["Secure"] : []),
    `Max-Age=${Math.floor(ttl / 1000)}`,
  ].join("; ");
}

function matches(request: Request, name: string, hash: string): boolean {
  const value = request.headers
    .get("cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((part) => part.startsWith(name + "="))
    ?.slice(name.length + 1);
  return (
    !!value &&
    timingSafeEqual(Buffer.from(credentialHash(value)), Buffer.from(hash))
  );
}

function refreshProof(request: Request, grant: z.output<typeof grantSchema>) {
  if (matches(request, ACP_REFRESH_COOKIE, grant.refreshHash)) return "current";
  if (
    grant.previousHash &&
    matches(request, ACP_REFRESH_COOKIE, grant.previousHash)
  )
    return "previous";
  return undefined;
}

export function hasAcpConnectionCredential(request: Request, hash: string) {
  return matches(request, ACP_CONNECTION_COOKIE, hash);
}

export async function createAcpConnection(state: AcpState, request: Request) {
  const connectionId = randomUUID();
  const secret = newCredential();
  const connection = connectionSchema.parse({
    credentialHash: credentialHash(secret),
    nonce: randomUUID(),
  });
  await state.set(
    connectionKey(connectionId),
    connection,
    ACP_DEFAULT_ACCESS_MS,
  );
  return {
    connectionId,
    credentialHash: connection.credentialHash,
    cookie: cookie(
      request,
      ACP_CONNECTION_COOKIE,
      secret,
      ACP_DEFAULT_ACCESS_MS,
    ),
  };
}

export async function bindAcpConnectionUser(args: {
  connectionId: string;
  credentialHash: string;
  refreshHash?: string | undefined;
  state: AcpState;
  user: User;
}): Promise<"completed" | "conflict" | "expired"> {
  const { connectionId: id, refreshHash, state, user } = args;
  return await locked(state, id, async (lock) => {
    const connection = await readAcpConnection(state, id);
    if (!connection || connection.credentialHash !== args.credentialHash)
      return "expired" as const;
    if (connection.user)
      return connection.user.id === user.id
        ? ("completed" as const)
        : ("conflict" as const);
    if (refreshHash) {
      const grant = grantSchema.parse({
        email: user.email,
        userId: user.id,
        nonce: connection.nonce,
        refreshHash,
        expiresAtMs: Date.now() + ACP_REFRESH_IDLE_MS,
      });
      await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
      await state.set(grantKey(id), grant, ACP_REFRESH_IDLE_MS);
    }
    await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
    await state.set(
      connectionKey(id),
      connectionSchema.parse({ ...connection, user }),
      refreshHash ? ACP_ACCESS_MS : ACP_DEFAULT_ACCESS_MS,
    );
    return "completed" as const;
  });
}

export async function recordAcpPrompt(
  state: AcpState,
  id: string,
  connection: AcpConnection,
) {
  await locked(state, id, async (lock) => {
    const grant = await readGrant(state, id);
    if (!grant || grant.userId !== connection.user?.id) return;
    await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
    await state.set(
      grantKey(id),
      { ...grant, expiresAtMs: Date.now() + ACP_REFRESH_IDLE_MS },
      ACP_REFRESH_IDLE_MS,
    );
  });
}

export async function refreshAcpConnection(
  state: AcpState,
  id: string,
  request: Request,
  findUser: (email: string) => Promise<User | undefined>,
): Promise<Response> {
  return await locked(state, id, async (lock) => {
    const grant = await readGrant(state, id);
    const proof = grant && refreshProof(request, grant);
    if (!grant || proof !== "current") {
      if (proof === "previous") await revoke(state, id, lock);
      return new Response(null, { status: 401 });
    }
    const user = await findUser(grant.email);
    const ttl = grant.expiresAtMs - Date.now();
    if (!user || user.id !== grant.userId || ttl <= 0) {
      await revoke(state, id, lock);
      return new Response(null, { status: 401 });
    }
    const access = newCredential();
    const refresh = newCredential();
    const accessTtl = Math.min(ttl, ACP_ACCESS_MS);
    const connection = connectionSchema.parse({
      user,
      nonce: grant.nonce,
      credentialHash: credentialHash(access),
    });
    await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
    await state.set(
      grantKey(id),
      {
        ...grant,
        previousHash: grant.refreshHash,
        refreshHash: credentialHash(refresh),
      },
      ttl,
    );
    await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
    await state.set(connectionKey(id), connection, accessTtl);
    const headers = new Headers({ "Cache-Control": "no-store" });
    headers.append(
      "Set-Cookie",
      cookie(request, ACP_CONNECTION_COOKIE, access, accessTtl),
    );
    headers.append(
      "Set-Cookie",
      cookie(request, ACP_REFRESH_COOKIE, refresh, ttl),
    );
    return new Response(null, { status: 202, headers });
  });
}

async function revoke(state: AcpState, id: string, lock: AcpLock) {
  await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
  await state.delete(grantKey(id));
  await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
  await state.delete(connectionKey(id));
  await state.delete(`${connectionKey(id)}:stream:connection:cursor`);
}

export async function deleteAcpConnection(
  state: AcpState,
  id: string,
  request: Request,
): Promise<boolean> {
  return await locked(state, id, async (lock) => {
    const connection = await readAcpConnection(state, id);
    if (
      !connection ||
      !hasAcpConnectionCredential(request, connection.credentialHash)
    ) {
      const grant = await readGrant(state, id);
      if (!grant || !refreshProof(request, grant)) return false;
    }
    await revoke(state, id, lock);
    return true;
  });
}
