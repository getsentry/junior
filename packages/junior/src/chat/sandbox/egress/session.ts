import type { AppContext } from "@/app/context-types";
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

// Module overview: store the short-lived state that connects a sandbox command
// to host egress.
//
// The sandbox gets a signed context token in its network policy URL; the proxy
// verifies that token on every forwarded request. Only shared installation
// grants keep remembered auth headers on the host. Auth-required and
// permission-denied signals are written here so the sandbox command runner can
// translate host egress failures into the same user-facing auth flow as direct
// tool calls.

const SANDBOX_EGRESS_TOKEN_VERSION = "v1";
const SANDBOX_EGRESS_HMAC_CONTEXT = "junior.sandbox_egress.v1";
const SANDBOX_EGRESS_SIGNAL_PREFIX = "sandbox-egress-signals";
// Bounds the signals kept per session. The commands that run at once read
// only the newest ones.
const MAX_SANDBOX_EGRESS_SIGNALS = 100;
const SANDBOX_EGRESS_LEASE_PREFIX = "sandbox-egress-lease";
const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
/** Treat a cached lease as expired this long before its provider expiry. */
const LEASE_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressCredentialContext,
  SandboxEgressCredentialLease,
  SandboxEgressPermissionDeniedSignal,
};

/** True when this grant may keep shared auth headers on the host. */
function isSharedInstallationGrant(
  grant: Pick<SandboxEgressCredentialLease["grant"], "name">,
): boolean {
  return grant.name.startsWith("installation-");
}

/**
 * Build the host key for a shared installation grant.
 *
 * Only installation grants are remembered. User and other grants issue live
 * headers each time, so they never write a host key.
 */
function leaseKey(
  provider: string,
  grant: SandboxEgressCredentialLease["grant"],
): string {
  return `${SANDBOX_EGRESS_LEASE_PREFIX}:${provider}:${grant.name}:shared`;
}

/** The state key of the signals that egress recorded for one session. */
function signalListKey(egressId: string): string {
  return `${SANDBOX_EGRESS_SIGNAL_PREFIX}:${egressId}`;
}

function base64Url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function fromBase64Url(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

/**
 * Sign a versioned context payload in the sandbox egress HMAC domain.
 *
 * `JUNIOR_SECRET` is the shared secret so proxy URLs cannot be forged by code
 * running inside the sandbox.
 */
function signPayload(app: Pick<AppContext, "config">, payload: string): string {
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
  // Refresh before hard expiry so a hop near the edge does not send a token
  // that dies between cache read and upstream use.
  if (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= Date.now() + LEASE_REFRESH_BUFFER_MS
  ) {
    return undefined;
  }
  return result.data;
}

function getSandboxEgressSecret(app: Pick<AppContext, "config">): string {
  const secret = app.config.secrets.juniorSecret;
  if (secret) {
    return secret;
  }
  throw new Error("Cannot determine sandbox egress secret (set JUNIOR_SECRET)");
}

/**
 * Create the signed Junior credential context embedded in the proxy URL.
 *
 * The token binds actor credentials to a specific sandbox egress id and a
 * short expiry. Vercel OIDC proves which VM sent a request; this token proves
 * which Junior actor and credential context that VM is allowed to use.
 */
export function createSandboxEgressCredentialToken(
  app: Pick<AppContext, "config">,
  input: {
    conversationId?: string | undefined;
    credentials: CredentialContext;
    egressId: string;
    source?: CredentialAuditSource | undefined;
    ttlMs?: number;
  },
): string {
  const ttlMs = Math.max(1, input.ttlMs ?? DEFAULT_SESSION_TTL_MS);
  const now = Date.now();
  const context: SandboxEgressCredentialContext = {
    ...(input.conversationId
      ? { conversationId: input.conversationId }
      : undefined),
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

/**
 * Verify the signed Junior credential context from the proxy URL.
 *
 * Returning `undefined` means the token is missing, expired, malformed, or not
 * signed with the current `JUNIOR_SECRET`.
 */
export function parseSandboxEgressCredentialToken(
  app: Pick<AppContext, "config">,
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
    return parseSandboxEgressContext(JSON.parse(fromBase64Url(encodedSession)));
  } catch {
    return undefined;
  }
}

/**
 * Remember auth headers for a shared installation grant.
 *
 * User and other grants are ignored here. TTL follows the provider expiry.
 * Sandbox context expiry still decides whether a request may use the headers;
 * it does not shorten a shared installation grant for other sandboxes.
 */
export async function setSandboxEgressCredentialLease(
  app: Pick<AppContext, "config" | "state">,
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

/** Load remembered auth headers for a shared installation grant. */
export async function getSandboxEgressCredentialLease(
  app: Pick<AppContext, "config" | "state">,
  provider: string,
  grant: SandboxEgressCredentialLease["grant"],
  _context: SandboxEgressCredentialContext,
): Promise<SandboxEgressCredentialLease | undefined> {
  if (!isSharedInstallationGrant(grant)) {
    return undefined;
  }
  const state = app.state;
  await state.connect();
  // A stale lease is a cache miss. The next issue saves it with the active
  // key.
  const stored = await readEncryptedState(
    app,
    state,
    leaseKey(provider, grant),
  );
  return stored?.stale ? undefined : parseLease(stored?.value);
}

/** Drop remembered installation headers after the upstream rejects them. */
export async function clearSandboxEgressCredentialLease(
  app: Pick<AppContext, "state">,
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

/**
 * Record that credential issuance needs user authorization.
 *
 * Each bash command that ran while it was recorded reads it after it ends, so
 * the agent can present a normal authorization-required response instead of a
 * raw proxy failure.
 */
export async function setSandboxEgressAuthRequiredSignal(
  app: Pick<AppContext, "state">,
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

/**
 * Record that the provider rejected an issued credential, or that Junior's
 * egress policy refused the request before it chose a credential.
 */
export async function setSandboxEgressPermissionDeniedSignal(
  app: Pick<AppContext, "state">,
  context: SandboxEgressCredentialContext,
  signal: PermissionDeniedSignalInput<SandboxEgressPermissionDeniedSignal>,
): Promise<void> {
  await appendSignal(app, context, {
    permission_denied: { ...signal, createdAtMs: Date.now() },
  });
}

async function appendSignal(
  app: Pick<AppContext, "state">,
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

// A write signal wins over a read signal, then a later one over an earlier
// one. A policy denial has no grant and counts as a write.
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

/**
 * Read the signals that egress recorded while one sandbox command ran. The
 * proxy cannot tell which command sent a request, so every command that ran
 * when a signal was recorded gets it, and commands run at the same time.
 */
export async function readSandboxEgressSignals(
  app: Pick<AppContext, "state">,
  egressId: string | undefined,
  window: SandboxEgressSignalWindow,
): Promise<SandboxEgressSignals> {
  if (!egressId) {
    return {};
  }
  const state = app.state;
  await state.connect();
  const entries = await state.getList(signalListKey(egressId));
  // The proxy and the runner stamp times on different hosts. The hops from
  // the runner to the command and from its request to the proxy are far
  // longer than their clock skew, so the window needs no slack. A slack
  // would hand a signal to the command that reruns right after a sign-in.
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
