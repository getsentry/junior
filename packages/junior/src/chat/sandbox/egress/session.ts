import type { BaseContext } from "@/base-context";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type * as z from "zod";
import type { CredentialAuditSource } from "@/chat/credentials/audit";
import type { CredentialContext } from "@/chat/credentials/context";
import {
  sandboxEgressCredentialContextSchema,
  sandboxEgressCredentialLeaseSchema,
  sandboxEgressSignalsResponseSchema,
  type SandboxEgressAuthRequiredSignal,
  type SandboxEgressCredentialContext,
  type SandboxEgressCredentialLease,
  type SandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/schemas";
import type {
  SandboxEgressSignals,
  SandboxEgressSignalWindow,
} from "@/chat/sandbox/egress/signals";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import { readLegacyThreadKeys } from "@/threads/legacy-keys";

const SANDBOX_EGRESS_TOKEN_VERSION = "v1";
const SANDBOX_EGRESS_HMAC_CONTEXT = "junior.sandbox_egress.v1";
const SANDBOX_EGRESS_SIGNAL_PREFIX = "sandbox-egress-signals";
const MAX_SANDBOX_EGRESS_SIGNALS = 100;
const SANDBOX_EGRESS_LEASE_PREFIX = "sandbox-egress-lease";
const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const LEASE_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressCredentialContext,
  SandboxEgressCredentialLease,
  SandboxEgressPermissionDeniedSignal,
};

function isSharedInstallationGrant(
  grant: Pick<SandboxEgressCredentialLease["grant"], "name">,
): boolean {
  return grant.name.startsWith("installation-");
}

function leaseKey(
  provider: string,
  grant: SandboxEgressCredentialLease["grant"],
): string {
  return `${SANDBOX_EGRESS_LEASE_PREFIX}:${provider}:${grant.name}:shared`;
}

function signalListKey(egressId: string): string {
  return `${SANDBOX_EGRESS_SIGNAL_PREFIX}:${egressId}`;
}

function base64Url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function fromBase64Url(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

function signPayload(
  app: Pick<BaseContext, "config">,
  payload: string,
): string {
  return createHmac("sha256", getSandboxEgressSecret(app))
    .update(`${SANDBOX_EGRESS_HMAC_CONTEXT}:${payload}`)
    .digest("base64url");
}

function timingSafeMatch(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, actualBuffer);
}

function parseSandboxEgressContext(
  value: unknown,
): SandboxEgressCredentialContext | undefined {
  const result = sandboxEgressCredentialContextSchema.safeParse(value);
  if (!result.success) {
    return undefined;
  }
  if (result.data.expiresAtMs <= Date.now()) {
    return undefined;
  }
  return result.data;
}

function parseLease(value: unknown): SandboxEgressCredentialLease | undefined {
  const result = sandboxEgressCredentialLeaseSchema.safeParse(value);
  if (!result.success) {
    return undefined;
  }
  const expiresAtMs = Date.parse(result.data.expiresAt);
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= Date.now() + LEASE_REFRESH_BUFFER_MS
  ) {
    return undefined;
  }
  return result.data;
}

function getSandboxEgressSecret(app: Pick<BaseContext, "config">): string {
  const secret = app.config.secrets.juniorSecret;
  if (secret) {
    return secret;
  }
  throw new Error("Cannot determine sandbox egress secret (set JUNIOR_SECRET)");
}

export function createSandboxEgressCredentialToken(
  app: Pick<BaseContext, "config">,
  input: {
    threadId?: string | undefined;
    credentials: CredentialContext;
    egressId: string;
    source?: CredentialAuditSource | undefined;
    ttlMs?: number;
  },
): string {
  const ttlMs = Math.max(1, input.ttlMs ?? DEFAULT_SESSION_TTL_MS);
  const now = Date.now();
  const context: SandboxEgressCredentialContext = {
    ...(input.threadId ? { threadId: input.threadId } : undefined),
    credentials: input.credentials,
    egressId: input.egressId,
    expiresAtMs: now + ttlMs,
    contextId: randomUUID(),
    ...(input.source ? { source: input.source } : undefined),
  };
  const payload = `${SANDBOX_EGRESS_TOKEN_VERSION}.${base64Url(
    JSON.stringify(context),
  )}`;
  return `${payload}.${signPayload(app, payload)}`;
}

export function parseSandboxEgressCredentialToken(
  app: Pick<BaseContext, "config">,
  token: string | undefined,
): SandboxEgressCredentialContext | undefined {
  if (!token) {
    return undefined;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== SANDBOX_EGRESS_TOKEN_VERSION) {
    return undefined;
  }
  const encodedSession = parts[1];
  const signature = parts[2];
  if (!encodedSession || !signature) {
    return undefined;
  }
  const payload = `${parts[0]}.${encodedSession}`;
  if (!timingSafeMatch(signPayload(app, payload), signature)) {
    return undefined;
  }
  try {
    return parseSandboxEgressContext(
      readLegacyThreadKeys(JSON.parse(fromBase64Url(encodedSession))),
    );
  } catch {
    return undefined;
  }
}

export async function setSandboxEgressCredentialLease(
  app: Pick<BaseContext, "config" | "state">,
  _context: SandboxEgressCredentialContext,
  lease: SandboxEgressCredentialLease,
): Promise<void> {
  if (!isSharedInstallationGrant(lease.grant)) {
    return;
  }
  const leaseExpiresAtMs = Date.parse(lease.expiresAt);
  if (!Number.isFinite(leaseExpiresAtMs) || leaseExpiresAtMs <= Date.now()) {
    return;
  }
  const ttlMs = Math.max(1, leaseExpiresAtMs - Date.now());
  const state = app.state;
  await state.connect();
  await createEncryptedState(app, state).set(
    leaseKey(lease.provider, lease.grant),
    lease,
    ttlMs,
  );
}

export async function getSandboxEgressCredentialLease(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
  grant: SandboxEgressCredentialLease["grant"],
  _context: SandboxEgressCredentialContext,
): Promise<SandboxEgressCredentialLease | undefined> {
  if (!isSharedInstallationGrant(grant)) {
    return undefined;
  }
  const state = app.state;
  await state.connect();
  const stored = await readEncryptedState(
    app,
    state,
    leaseKey(provider, grant),
  );
  return stored?.stale ? undefined : parseLease(stored?.value);
}

export async function clearSandboxEgressCredentialLease(
  app: Pick<BaseContext, "state">,
  provider: string,
  grant: SandboxEgressCredentialLease["grant"],
  _context: SandboxEgressCredentialContext,
): Promise<void> {
  if (!isSharedInstallationGrant(grant)) {
    return;
  }
  const state = app.state;
  await state.connect();
  await state.delete(leaseKey(provider, grant));
}

export async function setSandboxEgressAuthRequiredSignal(
  app: Pick<BaseContext, "state">,
  context: SandboxEgressCredentialContext,
  signal: Omit<SandboxEgressAuthRequiredSignal, "createdAtMs" | "kind"> & {
    kind?: SandboxEgressAuthRequiredSignal["kind"];
  },
): Promise<void> {
  await appendSignal(app, context, {
    auth_required: { ...signal, createdAtMs: Date.now() },
  });
}

type PermissionDeniedSignalInput<T> = T extends unknown
  ? Omit<T, "createdAtMs">
  : never;

export async function setSandboxEgressPermissionDeniedSignal(
  app: Pick<BaseContext, "state">,
  context: SandboxEgressCredentialContext,
  signal: PermissionDeniedSignalInput<SandboxEgressPermissionDeniedSignal>,
): Promise<void> {
  await appendSignal(app, context, {
    permission_denied: { ...signal, createdAtMs: Date.now() },
  });
}

async function appendSignal(
  app: Pick<BaseContext, "state">,
  context: SandboxEgressCredentialContext,
  entry: z.input<typeof sandboxEgressSignalsResponseSchema>,
): Promise<void> {
  const state = app.state;
  await state.connect();
  await state.appendToList(signalListKey(context.egressId), entry, {
    maxLength: MAX_SANDBOX_EGRESS_SIGNALS,
    ttlMs: Math.max(1, context.expiresAtMs - Date.now()),
  });
}

function pickSignal<
  T extends { createdAtMs: number; grant?: { access: string } },
>(signals: T[]): T | undefined {
  const rank = (signal: T) => (signal.grant?.access === "read" ? 0 : 1);
  return signals.reduce<T | undefined>(
    (best, signal) =>
      !best ||
      rank(signal) > rank(best) ||
      (rank(signal) === rank(best) && signal.createdAtMs >= best.createdAtMs)
        ? signal
        : best,
    undefined,
  );
}

export async function readSandboxEgressSignals(
  app: Pick<BaseContext, "state">,
  egressId: string | undefined,
  window: SandboxEgressSignalWindow,
): Promise<SandboxEgressSignals> {
  if (!egressId) {
    return {};
  }
  const state = app.state;
  await state.connect();
  const entries = await state.getList(signalListKey(egressId));
  const inWindow = (signal: { createdAtMs: number }) =>
    signal.createdAtMs >= window.startedAtMs &&
    signal.createdAtMs <= window.endedAtMs;
  const signals = entries.flatMap((entry) => {
    const parsed = sandboxEgressSignalsResponseSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  const authRequired = pickSignal(
    signals.flatMap(({ auth_required: signal }) =>
      signal && inWindow(signal) ? [signal] : [],
    ),
  );
  const permissionDenied = pickSignal(
    signals.flatMap(({ permission_denied: signal }) =>
      signal && inWindow(signal) ? [signal] : [],
    ),
  );
  return {
    ...(authRequired ? { authRequired } : undefined),
    ...(permissionDenied ? { permissionDenied } : undefined),
  };
}
