import type { BaseContext } from "@/base-context";
import { randomUUID } from "node:crypto";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import type { PluginDefinition } from "@/chat/plugins/types";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";

const SERVICE_ACCOUNT_KEY_PREFIX = "junior:mcp_service_account";
const SIGN_IN_KEY_PREFIX = "junior:mcp_service_account_sign_in";
const SIGN_IN_TTL_MS = 10 * 60 * 1000;
const UPDATE_LOCK_WAIT_MS = 5_000;

export interface McpServiceAccountCredentials {
  clientInformation: OAuthClientInformationMixed;
  connectedAtMs: number;
  connectedBy?: string;
  discoveryState?: OAuthDiscoveryState;
  redirectUrl: string;
  tokens: OAuthTokens;
}

function serviceAccountKey(provider: string): string {
  return `${SERVICE_ACCOUNT_KEY_PREFIX}:${provider}`;
}

function updateLockKey(provider: string): string {
  return `${serviceAccountKey(provider)}:update`;
}

const storedOAuthClientInformationSchema =
  z.custom<OAuthClientInformationMixed>(
    (value) => typeof value === "object" && value !== null,
  );
const storedOAuthDiscoveryStateSchema = z.custom<OAuthDiscoveryState>(
  (value) => typeof value === "object" && value !== null,
);
const storedOAuthTokensSchema = z.custom<OAuthTokens>(
  (value) => typeof value === "object" && value !== null,
);

const credentialsSchema = z.object({
  clientInformation: storedOAuthClientInformationSchema,
  connectedAtMs: z.number(),
  connectedBy: z.string().optional().catch(undefined),
  discoveryState: storedOAuthDiscoveryStateSchema.optional().catch(undefined),
  redirectUrl: z.string(),
  tokens: storedOAuthTokensSchema,
});

function parseCredentials(
  value: unknown,
): McpServiceAccountCredentials | undefined {
  try {
    const parsed = credentialsSchema.safeParse(
      typeof value === "string" ? JSON.parse(value) : value,
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function getMcpServiceAccountCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
): Promise<McpServiceAccountCredentials | undefined> {
  const state = app.state;
  const stored = await readEncryptedState(
    app,
    state,
    serviceAccountKey(provider),
  );
  const credentials = parseCredentials(stored?.value);
  if (credentials && stored?.stale) {
    await saveStaleCredentials(app, provider);
  }
  return credentials;
}

async function saveStaleCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
): Promise<void> {
  const state = app.state;
  await withLock(
    state,
    updateLockKey(provider),
    async (lock) => {
      const key = serviceAccountKey(provider);
      const current = await readEncryptedState(app, state, key);
      const credentials = parseCredentials(current?.value);
      if (!current?.stale || !credentials) return;
      await fenceLock(state, lock);
      await putMcpServiceAccountCredentials(app, provider, credentials);
    },
    { ttlMs: MUTATION_LOCK_TTL_MS },
  );
}

export async function putMcpServiceAccountCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
  credentials: McpServiceAccountCredentials,
): Promise<void> {
  await createEncryptedState(app, app.state).set(
    serviceAccountKey(provider),
    credentials,
  );
}

export async function deleteMcpServiceAccountCredentials(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
): Promise<void> {
  await app.state.delete(serviceAccountKey(provider));
}

function clientMetadata(
  app: Pick<BaseContext, "config">,
  redirectUrl: string,
): OAuthClientMetadata {
  return {
    client_name: `${app.config.bot.name} MCP Service Account`,
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

function reconnectMessage(provider: string): string {
  return `The ${provider} service account is not authorized anymore. An admin must run \`junior service-account connect ${provider}\`.`;
}

export function createMcpServiceAccountClientProvider(
  app: Pick<BaseContext, "config" | "state">,
  provider: string,
  connected: McpServiceAccountCredentials,
): OAuthClientProvider {
  let lastRefreshToken = connected.tokens.refresh_token;
  let tokensRejected = false;

  const withStoreLock = async <T>(
    run: (fence: () => Promise<void>) => Promise<T>,
  ): Promise<T> => {
    const state = app.state;
    const result = await withLock(
      state,
      updateLockKey(provider),
      async (lock) => await run(() => fenceLock(state, lock)),
      { ttlMs: MUTATION_LOCK_TTL_MS, waitMs: UPDATE_LOCK_WAIT_MS },
    );
    if (!result.acquired) {
      throw new Error(
        `Timed out waiting to update the ${provider} service account`,
      );
    }
    return result.value;
  };

  const update = async (
    patch: Partial<McpServiceAccountCredentials>,
  ): Promise<void> => {
    await withStoreLock(async (fence) => {
      const current = await getMcpServiceAccountCredentials(app, provider);
      if (!current) {
        throw new Error(reconnectMessage(provider));
      }
      await fence();
      await putMcpServiceAccountCredentials(app, provider, {
        ...current,
        ...patch,
      });
    });
  };

  return {
    redirectUrl: connected.redirectUrl,
    clientMetadata: clientMetadata(app, connected.redirectUrl),
    clientInformation: async () =>
      (await getMcpServiceAccountCredentials(app, provider))?.clientInformation,
    saveClientInformation: async (clientInformation) => {
      await update({ clientInformation });
    },
    tokens: async () => {
      const tokens = (await getMcpServiceAccountCredentials(app, provider))
        ?.tokens;
      if (tokensRejected) {
        if (!tokens || tokens.refresh_token === lastRefreshToken) {
          return undefined;
        }
        tokensRejected = false;
      }
      lastRefreshToken = tokens?.refresh_token;
      return tokens;
    },
    saveTokens: async (tokens) => {
      tokensRejected = false;
      lastRefreshToken = tokens.refresh_token;
      await update({ tokens });
    },
    discoveryState: async () =>
      (await getMcpServiceAccountCredentials(app, provider))?.discoveryState,
    saveDiscoveryState: async (discoveryState) => {
      await update({ discoveryState });
    },
    invalidateCredentials: (scope) => {
      if (scope === "all" || scope === "tokens") {
        tokensRejected = true;
      }
    },
    redirectToAuthorization: async () => {
      const revoked = await withStoreLock(async (fence) => {
        const stored = await getMcpServiceAccountCredentials(app, provider);
        if (!stored) {
          return true;
        }
        if (
          (!tokensRejected && stored.tokens.refresh_token) ||
          stored.tokens.refresh_token !== lastRefreshToken
        ) {
          return false;
        }
        await fence();
        await deleteMcpServiceAccountCredentials(app, provider);
        logWarn("mcp.service_account.disconnected", {
          "app.plugin.name": provider,
        });
        return true;
      });
      if (!revoked) {
        throw new Error(
          `The ${provider} service account could not refresh its token. Try again later.`,
        );
      }
      throw new McpAuthorizationRequiredError(
        provider,
        reconnectMessage(provider),
      );
    },
    saveCodeVerifier: () => undefined,
    codeVerifier: () => {
      throw new Error(reconnectMessage(provider));
    },
  };
}

interface McpServiceAccountSignIn {
  clientInformation: OAuthClientInformationMixed;
  codeVerifier: string;
  discoveryState?: OAuthDiscoveryState;
  provider: string;
  redirectUrl: string;
  startedBy?: string;
}

function signInKey(state: string): string {
  return `${SIGN_IN_KEY_PREFIX}:${state}`;
}

const signInSchema = z.object({
  clientInformation: storedOAuthClientInformationSchema,
  codeVerifier: z.string(),
  discoveryState: storedOAuthDiscoveryStateSchema.optional().catch(undefined),
  provider: z.string(),
  redirectUrl: z.string(),
  startedBy: z.string().optional().catch(undefined),
});

function parseSignIn(value: unknown): McpServiceAccountSignIn | undefined {
  const parsed = signInSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export type McpServiceAccountSignInResult =
  | { ok: true; credentials: McpServiceAccountCredentials }
  | { ok: false; message: string };

function signInProvider(
  app: Pick<BaseContext, "config">,
  input: {
    pending?: McpServiceAccountSignIn;
    redirectUrl: string;
    state?: string;
  },
) {
  const captured: {
    authorizationUrl?: URL;
    clientInformation?: OAuthClientInformationMixed | undefined;
    codeVerifier?: string | undefined;
    discoveryState?: OAuthDiscoveryState | undefined;
    tokens?: OAuthTokens;
  } = {
    clientInformation: input.pending?.clientInformation,
    codeVerifier: input.pending?.codeVerifier,
    discoveryState: input.pending?.discoveryState,
  };
  const provider: OAuthClientProvider = {
    redirectUrl: input.redirectUrl,
    clientMetadata: clientMetadata(app, input.redirectUrl),
    ...(input.state ? { state: () => input.state as string } : undefined),
    clientInformation: () => captured.clientInformation,
    saveClientInformation: (next) => {
      captured.clientInformation = next;
    },
    tokens: () => captured.tokens,
    saveTokens: (next) => {
      captured.tokens = next;
    },
    discoveryState: () => captured.discoveryState,
    saveDiscoveryState: (next) => {
      captured.discoveryState = next;
    },
    redirectToAuthorization: (url) => {
      captured.authorizationUrl = url;
    },
    saveCodeVerifier: (next) => {
      captured.codeVerifier = next;
    },
    codeVerifier: () => {
      if (!captured.codeVerifier) {
        throw new Error("Missing MCP OAuth code verifier");
      }
      return captured.codeVerifier;
    },
  };
  return { captured, provider };
}

function requireServiceAccountMcp(plugin: PluginDefinition) {
  const mcp = plugin.manifest.mcp;
  if (!mcp || !plugin.manifest.accounts?.serviceAccount) {
    throw new Error(
      `Plugin "${plugin.manifest.name}" does not support a service account`,
    );
  }
  return mcp;
}

export async function startMcpServiceAccountSignIn(
  app: Pick<BaseContext, "config" | "state">,
  input: {
    plugin: PluginDefinition;
    redirectUrl: string;
    startedBy?: string;
  },
): Promise<{ authorizationUrl: URL }> {
  const mcp = requireServiceAccountMcp(input.plugin);
  const provider = input.plugin.manifest.name;
  const state = randomUUID();
  const signIn = signInProvider(app, { redirectUrl: input.redirectUrl, state });
  if ((await auth(signIn.provider, { serverUrl: mcp.url })) !== "REDIRECT") {
    throw new Error(`${provider} did not start an OAuth sign-in`);
  }
  const { authorizationUrl, clientInformation, codeVerifier, discoveryState } =
    signIn.captured;
  if (!authorizationUrl || !clientInformation || !codeVerifier) {
    throw new Error(`${provider} did not return an authorization URL`);
  }
  await createEncryptedState(app, app.state).set(
    signInKey(state),
    {
      clientInformation,
      codeVerifier,
      ...(discoveryState ? { discoveryState } : undefined),
      provider,
      redirectUrl: input.redirectUrl,
      ...(input.startedBy ? { startedBy: input.startedBy } : undefined),
    } satisfies McpServiceAccountSignIn,
    SIGN_IN_TTL_MS,
  );
  return { authorizationUrl };
}

export async function finishMcpServiceAccountSignIn(
  app: Pick<BaseContext, "config" | "state">,
  input: {
    callback: URLSearchParams;
    connectedBy?: string;
    plugin: PluginDefinition;
  },
): Promise<McpServiceAccountSignInResult> {
  const mcp = requireServiceAccountMcp(input.plugin);
  const provider = input.plugin.manifest.name;
  const state = input.callback.get("state");
  const pending = state
    ? parseSignIn(
        await createEncryptedState(app, app.state).get(signInKey(state)),
      )
    : undefined;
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
  const authorizationCode = input.callback.get("code");
  if (!authorizationCode) {
    return {
      ok: false,
      message: `${provider} did not return an authorization code.`,
    };
  }
  const signIn = signInProvider(app, {
    pending,
    redirectUrl: pending.redirectUrl,
  });
  await auth(signIn.provider, { serverUrl: mcp.url, authorizationCode });
  const { clientInformation, discoveryState, tokens } = signIn.captured;
  if (!clientInformation || !tokens) {
    throw new Error(`${provider} did not issue tokens`);
  }

  const credentials: McpServiceAccountCredentials = {
    clientInformation,
    connectedAtMs: Date.now(),
    ...(input.connectedBy ? { connectedBy: input.connectedBy } : undefined),
    ...(discoveryState ? { discoveryState } : undefined),
    redirectUrl: pending.redirectUrl,
    tokens,
  };
  await putMcpServiceAccountCredentials(app, provider, credentials);
  return { ok: true, credentials };
}
