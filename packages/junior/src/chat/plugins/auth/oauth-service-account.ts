import type { BaseContext } from "@/base-context";
import { randomBytes } from "node:crypto";
import * as z from "zod";
import { hasRequiredOAuthScope } from "@/chat/credentials/oauth-scope";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import {
  pluginEnvValue,
  type PluginEnvSource,
} from "@/chat/plugins/plugin-env";
import type { PluginDefinition, PluginOAuthConfig } from "../types";
import {
  buildOAuthTokenRequest,
  parseOAuthAccessTokenResponse,
} from "./oauth-request";

const SERVICE_ACCOUNT_KEY_PREFIX = "junior:oauth_service_account";
const SIGN_IN_KEY_PREFIX = "junior:oauth_service_account_sign_in";
const SIGN_IN_TTL_MS = 10 * 60 * 1000;
const REFRESH_LOCK_TTL_MS = 30_000;
const REFRESH_LOCK_WAIT_MS = 30_000;
const TOKEN_EXCHANGE_TIMEOUT_MS = 20_000;

export interface OAuthServiceAccountCredentials {
  accessToken: string;
  connectedAtMs: number;
  connectedBy?: string;
  expiresAt?: number;
  refreshToken?: string;
  refreshTokenExpiresAt?: number;
  scope?: string;
}

const credentialsSchema = z.object({
  accessToken: z.string().min(1),
  connectedAtMs: z.number(),
  connectedBy: z.string().optional().catch(undefined),
  expiresAt: z.number().optional(),
  refreshToken: z.string().min(1).optional(),
  refreshTokenExpiresAt: z.number().optional(),
  scope: z.string().optional(),
});

function serviceAccountKey(provider: string): string {
  return `${SERVICE_ACCOUNT_KEY_PREFIX}:${provider}`;
}

function parseCredentials(
  value: unknown,
): OAuthServiceAccountCredentials | undefined {
  const parsed = credentialsSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export async function getOAuthServiceAccountCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
): Promise<OAuthServiceAccountCredentials | undefined> {
  const state = app.state;
  const stored = await readEncryptedState(
    app,
    state,
    serviceAccountKey(provider),
  );
  const credentials = parseCredentials(stored?.value);
  if (credentials && stored?.stale) {
    await withLock(
      state,
      updateLockKey(provider),
      async (lock) => {
        const current = await readEncryptedState(
          app,
          state,
          serviceAccountKey(provider),
        );
        const latest = parseCredentials(current?.value);
        if (!current?.stale || !latest) return;
        await fenceLock(state, lock);
        await putOAuthServiceAccountCredentials(app, provider, latest);
      },
      { ttlMs: MUTATION_LOCK_TTL_MS },
    );
  }
  return credentials;
}

export async function putOAuthServiceAccountCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
  credentials: OAuthServiceAccountCredentials,
): Promise<void> {
  await createEncryptedState(app, app.state).set(
    serviceAccountKey(provider),
    credentials,
  );
}

export async function deleteOAuthServiceAccountCredentials(
  app: Pick<BaseContext, "state">,
  provider: string,
): Promise<void> {
  await app.state.delete(serviceAccountKey(provider));
}

function updateLockKey(provider: string): string {
  return `${serviceAccountKey(provider)}:update`;
}

export async function withOAuthServiceAccountLock<T>(
  app: Pick<BaseContext, "state">,
  provider: string,
  run: (fence: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const state = app.state;
  const result = await withLock(
    state,
    updateLockKey(provider),
    async (lock) => await run(() => fenceLock(state, lock)),
    { ttlMs: REFRESH_LOCK_TTL_MS, waitMs: REFRESH_LOCK_WAIT_MS },
  );
  if (!result.acquired) {
    throw new Error(
      `Timed out waiting to update the ${provider} service account`,
    );
  }
  return result.value;
}

const signInSchema = z.object({
  provider: z.string(),
  redirectUrl: z.string(),
  startedBy: z.string().optional().catch(undefined),
});

function signInKey(state: string): string {
  return `${SIGN_IN_KEY_PREFIX}:${state}`;
}

function requireServiceAccountOAuth(
  plugin: PluginDefinition,
): PluginOAuthConfig {
  const { oauth, accounts, name } = plugin.manifest;
  if (!oauth || !accounts?.serviceAccount?.operations) {
    throw new Error(
      `Plugin "${name}" does not support an OAuth service account`,
    );
  }
  return oauth;
}

function requireEnv(app: PluginEnvSource, name: string): string {
  const value = pluginEnvValue(app, name);
  if (!value) {
    throw new Error(`Missing ${name} environment variable`);
  }
  return value;
}

export async function startOAuthServiceAccountSignIn(
  app: Pick<BaseContext, "config" | "state">,
  input: {
    plugin: PluginDefinition;
    redirectUrl: string;
    startedBy?: string;
  },
): Promise<{ authorizationUrl: URL }> {
  const oauth = requireServiceAccountOAuth(input.plugin);
  const clientId = requireEnv(app, oauth.clientIdEnv);
  const state = randomBytes(32).toString("hex");
  await createEncryptedState(app, app.state).set(
    signInKey(state),
    {
      provider: input.plugin.manifest.name,
      redirectUrl: input.redirectUrl,
      ...(input.startedBy ? { startedBy: input.startedBy } : undefined),
    } satisfies z.input<typeof signInSchema>,
    SIGN_IN_TTL_MS,
  );
  const authorizationUrl = new URL(oauth.authorizeEndpoint);
  authorizationUrl.searchParams.set("client_id", clientId);
  authorizationUrl.searchParams.set("state", state);
  authorizationUrl.searchParams.set("redirect_uri", input.redirectUrl);
  authorizationUrl.searchParams.set("response_type", "code");
  if (oauth.scope) {
    authorizationUrl.searchParams.set("scope", oauth.scope);
  }
  for (const [key, value] of Object.entries(oauth.authorizeParams ?? {})) {
    authorizationUrl.searchParams.set(key, value);
  }
  return { authorizationUrl };
}

export async function finishOAuthServiceAccountSignIn(
  app: Pick<BaseContext, "config" | "state">,
  input: {
    callback: URLSearchParams;
    connectedBy?: string;
    plugin: PluginDefinition;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const oauth = requireServiceAccountOAuth(input.plugin);
  const provider = input.plugin.manifest.name;
  const state = input.callback.get("state");
  const parsedPending = state
    ? signInSchema.safeParse(
        await createEncryptedState(app, app.state).get(signInKey(state)),
      )
    : undefined;
  const pending = parsedPending?.success ? parsedPending.data : undefined;
  if (
    !state ||
    !pending ||
    pending.provider !== provider ||
    pending.startedBy !== input.connectedBy
  ) {
    return {
      ok: false,
      message: "This sign-in expired or did not start here. Start it again.",
    };
  }
  await app.state.delete(signInKey(state));
  const error = input.callback.get("error");
  if (error) {
    return {
      ok: false,
      message: `${provider} did not finish the sign-in (${error}).`,
    };
  }
  const code = input.callback.get("code");
  if (!code) {
    return {
      ok: false,
      message: `${provider} did not return an authorization code.`,
    };
  }

  const request = buildOAuthTokenRequest({
    clientId: requireEnv(app, oauth.clientIdEnv),
    clientSecret: requireEnv(app, oauth.clientSecretEnv),
    payload: {
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUrl,
    },
    tokenAuthMethod: oauth.tokenAuthMethod,
    tokenExtraHeaders: oauth.tokenExtraHeaders,
  });
  const response = await fetch(oauth.tokenEndpoint, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
  });
  if (!response.ok) {
    return {
      ok: false,
      message: `${provider} did not issue tokens (HTTP ${response.status}). Start the sign-in again.`,
    };
  }
  const tokens = parseOAuthAccessTokenResponse(
    await response.json(),
    oauth.scope,
    { treatEmptyScopeAsUnreported: oauth.treatEmptyScopeAsUnreported },
  );
  if (!hasRequiredOAuthScope(tokens.scope, oauth.scope)) {
    return {
      ok: false,
      message: `${provider} did not grant the required access (${oauth.scope}).`,
    };
  }
  await putOAuthServiceAccountCredentials(app, provider, {
    ...tokens,
    connectedAtMs: Date.now(),
    ...(input.connectedBy ? { connectedBy: input.connectedBy } : undefined),
  });
  return { ok: true };
}
