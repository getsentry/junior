import type { BaseContext } from "@/base-context";
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { PluginMcpOAuthClientConfig } from "@sentry/junior-plugin-api";
import {
  deleteMcpServerSessionId,
  getMcpAuthSession,
  getMcpServerSessionId,
  getMcpStoredOAuthCredentials,
  patchMcpAuthSession,
  putMcpServerSessionId,
  putMcpAuthSession,
  putMcpStoredOAuthCredentials,
  type McpAuthSessionState,
} from "./auth-store";
import type { McpLoginOwner } from "./token-refresh";
import {
  pluginEnvValue,
  type PluginEnvSource,
} from "@/chat/plugins/plugin-env";

export function createClientMetadata(
  app: Pick<BaseContext, "config">,
  callbackUrl: string,
): OAuthClientMetadata {
  return {
    client_name: `${app.config.bot.name} MCP Client`,
    redirect_uris: [callbackUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

function clientAllowsRedirectUri(
  clientInformation: OAuthClientInformationMixed,
  callbackUrl: string,
): boolean {
  const redirectUris = (clientInformation as { redirect_uris?: unknown })
    .redirect_uris;
  if (!Array.isArray(redirectUris)) {
    return true;
  }
  return redirectUris.includes(callbackUrl);
}

function requireEnv(app: PluginEnvSource, name: string): string {
  const value = pluginEnvValue(app, name);
  if (!value) {
    throw new Error(`MCP OAuth client env var ${name} is unset`);
  }
  return value;
}

export async function readMcpClientInformation(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  input: {
    callbackUrl: string;
    oauthClient: PluginMcpOAuthClientConfig | undefined;
    provider: string;
    userId: string;
  },
): Promise<OAuthClientInformationMixed | undefined> {
  if (input.oauthClient) {
    return {
      client_id: requireEnv(app, input.oauthClient.clientIdEnv),
      client_secret: requireEnv(app, input.oauthClient.clientSecretEnv),
    };
  }
  const credentials = await getMcpStoredOAuthCredentials(
    app,
    input.userId,
    input.provider,
  );
  const clientInformation = credentials?.clientInformation;
  return clientInformation &&
    clientAllowsRedirectUri(clientInformation, input.callbackUrl)
    ? clientInformation
    : undefined;
}

export function requestedScope(
  authorizationUrl: string | undefined,
): string | undefined {
  return (
    URL.parse(authorizationUrl ?? "")?.searchParams.get("scope") ?? undefined
  );
}

export class StateBackedMcpOAuthClientProvider implements OAuthClientProvider {
  readonly clientMetadata: OAuthClientMetadata;

  readonly authSessionId: string;
  private readonly callbackUrl: string;
  private readonly sessionContext:
    | Omit<
        McpAuthSessionState,
        | "schemaVersion"
        | "authSessionId"
        | "authorizationUrl"
        | "codeVerifier"
        | "createdAtMs"
        | "updatedAtMs"
      >
    | undefined;
  private readonly runCredentialMutation:
    | (<T>(mutation: () => Promise<T>) => Promise<T>)
    | undefined;
  private readonly oauthClient: PluginMcpOAuthClientConfig | undefined;
  private readonly metadataDocumentUrl: string | undefined;
  private authorizationServerMetadata: AuthorizationServerMetadata | undefined;
  private needsMoreScope = () => false;
  private readonly app: Pick<BaseContext, "config" | "sql" | "state">;

  constructor(
    app: Pick<BaseContext, "config" | "sql" | "state">,
    authSessionId: string,
    callbackUrl: string,
    sessionContext?: Omit<
      McpAuthSessionState,
      | "schemaVersion"
      | "authSessionId"
      | "authorizationUrl"
      | "codeVerifier"
      | "createdAtMs"
      | "updatedAtMs"
    >,
    runCredentialMutation?: <T>(mutation: () => Promise<T>) => Promise<T>,
    oauthClient?: PluginMcpOAuthClientConfig,
    metadataDocumentUrl?: string,
  ) {
    this.app = app;
    this.authSessionId = authSessionId;
    this.callbackUrl = callbackUrl;
    this.sessionContext = sessionContext;
    this.runCredentialMutation = runCredentialMutation;
    this.oauthClient = oauthClient;
    this.metadataDocumentUrl = metadataDocumentUrl;
    this.clientMetadata = createClientMetadata(app, callbackUrl);
  }

  get clientMetadataUrl(): string | undefined {
    if (
      this.oauthClient ||
      this.authorizationServerMetadata?.registration_endpoint ||
      !this.metadataDocumentUrl?.startsWith("https://")
    ) {
      return undefined;
    }
    return this.metadataDocumentUrl;
  }

  get redirectUrl(): string {
    return this.callbackUrl;
  }

  async state(): Promise<string> {
    return this.authSessionId;
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const session = await this.getCredentialContext();
    return await readMcpClientInformation(this.app, {
      callbackUrl: this.callbackUrl,
      oauthClient: this.oauthClient,
      provider: session.provider,
      userId: session.userId,
    });
  }

  async saveClientInformation(
    clientInformation: OAuthClientInformationMixed,
  ): Promise<void> {
    await this.mutateCredentials(async () => {
      const session = await this.getCredentialContext();
      const credentials =
        (await getMcpStoredOAuthCredentials(
          this.app,
          session.userId,
          session.provider,
        )) ?? {};
      await putMcpStoredOAuthCredentials(
        this.app,
        session.userId,
        session.provider,
        {
          ...credentials,
          clientInformation,
        },
      );
    });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const session = await this.getCredentialContext();
    const credentials = await getMcpStoredOAuthCredentials(
      this.app,
      session.userId,
      session.provider,
    );
    const tokens = credentials?.tokens;
    if (!tokens || !this.signsInForMoreScope()) return tokens;
    const { refresh_token: _refreshToken, ...withoutRefreshToken } = tokens;
    return withoutRefreshToken;
  }

  needsMoreScopeWhen(needsMoreScope: () => boolean): void {
    this.needsMoreScope = needsMoreScope;
  }

  private signsInForMoreScope(): boolean {
    return (
      this.needsMoreScope() &&
      this.sessionContext?.coreTurn !== undefined &&
      !this.oauthClient?.scope
    );
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.mutateCredentials(async () => {
      const session = await this.getCredentialContext();
      const credentials =
        (await getMcpStoredOAuthCredentials(
          this.app,
          session.userId,
          session.provider,
        )) ?? {};
      const scope =
        tokens.scope ??
        (this.sessionContext
          ? credentials.tokens?.scope
          : requestedScope((await this.requireSession()).authorizationUrl));
      await putMcpStoredOAuthCredentials(
        this.app,
        session.userId,
        session.provider,
        {
          ...credentials,
          tokens: { ...tokens, ...(scope ? { scope } : undefined) },
        },
      );
    });
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    if (this.oauthClient?.scope) {
      authorizationUrl.searchParams.set("scope", this.oauthClient.scope);
    } else if (this.needsMoreScope()) {
      const current = (await this.tokens())?.scope;
      const missing = authorizationUrl.searchParams.get("scope");
      if (current && missing) {
        const scopes = new Set(`${current} ${missing}`.split(" "));
        authorizationUrl.searchParams.set("scope", [...scopes].join(" "));
      }
    }
    for (const [key, value] of Object.entries(
      this.oauthClient?.authorizeParams ?? {},
    )) {
      authorizationUrl.searchParams.set(key, value);
    }
    const existing = await getMcpAuthSession(this.app, this.authSessionId);
    if (
      existing?.authorizationUrl &&
      existing.authorizationUrl !== authorizationUrl.toString()
    ) {
      throw new Error("MCP OAuth authorization attempt is already initialized");
    }
    await this.ensureSession({
      authorizationUrl: authorizationUrl.toString(),
    });
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    const existing = await getMcpAuthSession(this.app, this.authSessionId);
    if (existing?.codeVerifier && existing.codeVerifier !== codeVerifier) {
      throw new Error("MCP OAuth authorization attempt is already initialized");
    }
    await this.ensureSession({ codeVerifier });
  }

  async codeVerifier(): Promise<string> {
    const session = await this.requireSession();
    if (!session.codeVerifier) {
      throw new Error("Missing MCP OAuth code verifier");
    }
    return session.codeVerifier;
  }

  async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
    this.authorizationServerMetadata = state.authorizationServerMetadata;
    await this.mutateCredentials(async () => {
      const session = await this.getCredentialContext();
      const credentials =
        (await getMcpStoredOAuthCredentials(
          this.app,
          session.userId,
          session.provider,
        )) ?? {};
      await putMcpStoredOAuthCredentials(
        this.app,
        session.userId,
        session.provider,
        {
          ...credentials,
          discoveryState: state,
        },
      );
    });
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    const session = await this.getCredentialContext();
    const credentials = await getMcpStoredOAuthCredentials(
      this.app,
      session.userId,
      session.provider,
    );
    this.authorizationServerMetadata =
      credentials?.discoveryState?.authorizationServerMetadata;
    return credentials?.discoveryState;
  }

  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ): Promise<void> {
    await this.mutateCredentials(async () => {
      const session = await this.getCredentialContext();
      const credentials =
        (await getMcpStoredOAuthCredentials(
          this.app,
          session.userId,
          session.provider,
        )) ?? {};

      await putMcpStoredOAuthCredentials(
        this.app,
        session.userId,
        session.provider,
        {
          ...(scope === "tokens" || scope === "all"
            ? undefined
            : credentials.tokens
              ? { tokens: credentials.tokens }
              : {}),
          ...(scope === "client" || scope === "all"
            ? undefined
            : credentials.clientInformation
              ? { clientInformation: credentials.clientInformation }
              : {}),
          ...(scope === "discovery" || scope === "all"
            ? undefined
            : credentials.discoveryState
              ? { discoveryState: credentials.discoveryState }
              : {}),
        },
      );
    });
  }

  async mcpLoginOwner(): Promise<McpLoginOwner> {
    const session = await this.getCredentialContext();
    return { provider: session.provider, userId: session.userId };
  }

  async getMcpServerSessionId(): Promise<string | undefined> {
    const session = await this.getCredentialContext();
    return await getMcpServerSessionId(
      this.app,
      session.userId,
      session.provider,
    );
  }

  async saveMcpServerSessionId(sessionId: string | undefined): Promise<void> {
    await this.mutateCredentials(async () => {
      const session = await this.getCredentialContext();
      if (!sessionId) {
        await deleteMcpServerSessionId(
          this.app,
          session.userId,
          session.provider,
        );
        return;
      }

      await putMcpServerSessionId(
        this.app,
        session.userId,
        session.provider,
        sessionId,
      );
    });
  }

  private async mutateCredentials<T>(mutation: () => Promise<T>): Promise<T> {
    return this.runCredentialMutation
      ? await this.runCredentialMutation(mutation)
      : await mutation();
  }

  private async getCredentialContext() {
    return this.sessionContext ?? (await this.requireSession());
  }

  private async ensureSession(patch: Partial<McpAuthSessionState>) {
    const existing = await getMcpAuthSession(this.app, this.authSessionId);
    if (existing) {
      return await patchMcpAuthSession(this.app, this.authSessionId, patch);
    }
    if (!this.sessionContext) {
      throw new Error(`Unknown MCP auth session: ${this.authSessionId}`);
    }

    const now = Date.now();
    const nextSession: McpAuthSessionState = {
      schemaVersion: 2,
      authSessionId: this.authSessionId,
      ...this.sessionContext,
      ...patch,
      createdAtMs: now,
      updatedAtMs: now,
    };
    await putMcpAuthSession(this.app, nextSession);
    return nextSession;
  }

  private async requireSession() {
    const session = await getMcpAuthSession(this.app, this.authSessionId);
    if (!session) {
      throw new Error(`Unknown MCP auth session: ${this.authSessionId}`);
    }
    return session;
  }
}
