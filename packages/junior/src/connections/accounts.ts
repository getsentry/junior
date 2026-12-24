import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { mapBounded } from "@/fan-out";
import type { WebActor } from "@/chat/actor";
import { hasRequiredOAuthScope } from "@/chat/credentials/oauth-scope";
import { unlinkProvider } from "@/connections/unlink-provider";
import { deleteProviderIdentityForUser } from "@/chat/identities/sql";
import type {
  StoredTokens,
  UserTokenStore,
} from "@/chat/credentials/user-token-store";
import { getMcpStoredOAuthCredentials } from "@/chat/mcp/auth-store";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import { startOAuthFlow } from "@/chat/oauth-flow";
import type { PluginDefinition } from "@/chat/plugins/types";
import { hasMcpSignIn, startMcpSignIn } from "./mcp-sign-in";

export interface Connection {
  provider: string;
  displayName: string;
  description: string;
  account?: { label: string; url?: string };
  connected: boolean;
}

export async function readConnectedOAuthTokens(
  userId: string,
  plugin: PluginDefinition,
  userTokenStore: UserTokenStore,
): Promise<StoredTokens | undefined> {
  if (!plugin.manifest.oauth && !plugin.manifest.credentials) {
    return undefined;
  }
  const stored = await userTokenStore.get(userId, plugin.manifest.name);
  return stored &&
    hasRequiredOAuthScope(stored.scope, plugin.manifest.oauth?.scope)
    ? stored
    : undefined;
}

function isConnectable(plugin: PluginDefinition): boolean {
  return Boolean(plugin.manifest.oauth) || hasMcpSignIn(plugin);
}

async function hasMcpAccount(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  userId: string,
  plugin: PluginDefinition,
): Promise<boolean> {
  if (!hasMcpSignIn(plugin)) return false;
  const { name } = plugin.manifest;
  return Boolean(
    (await getMcpStoredOAuthCredentials(app, userId, name))?.tokens,
  );
}

export async function listConnections(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  userId: string,
  userTokenStore: UserTokenStore,
): Promise<Connection[]> {
  const plugins = app.catalog.getProviders().filter(isConnectable);
  return await mapBounded(plugins, async (plugin) => {
    const tokens = await readConnectedOAuthTokens(
      userId,
      plugin,
      userTokenStore,
    );
    const account = tokens?.account;
    return {
      provider: plugin.manifest.name,
      displayName: plugin.manifest.displayName,
      description: plugin.manifest.description,
      connected: Boolean(tokens) || (await hasMcpAccount(app, userId, plugin)),
      ...(account
        ? {
            account: {
              label: account.label ?? account.id,
              ...(account.url ? { url: account.url } : undefined),
            },
          }
        : undefined),
    };
  });
}

export function isConnectableProvider(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): boolean {
  const plugin = app.catalog.getDefinition(provider);
  return Boolean(plugin && isConnectable(plugin));
}

export async function startConnection(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  provider: string,
  actor: WebActor,
): Promise<
  { ok: true; authorizationUrl: string } | { ok: false; error: string }
> {
  const plugin = app.catalog.getDefinition(provider);
  if (plugin && hasMcpSignIn(plugin)) {
    return await startMcpSignIn(app, plugin, actor.userId);
  }
  let request: OAuthAuthorizationRequest | undefined;
  const result = await startOAuthFlow(app, provider, {
    actorId: actor.userId,
    actor,
    authorization: {
      callback: "gateway",
      deliver: async (next) => {
        request = next;
        return "in_context";
      },
    },
  });
  if (!result.ok) return result;
  if (!request) {
    throw new Error("OAuth flow finished without an authorization request");
  }
  return { ok: true, authorizationUrl: request.authorizationUrl };
}

export async function disconnectConnection(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  userId: string,
  provider: string,
  userTokenStore: UserTokenStore,
): Promise<void> {
  const tokens = await userTokenStore.get(userId, provider);
  if (tokens?.account) {
    await deleteProviderIdentityForUser(
      app,
      app.sql,
      userId,
      provider,
      tokens.account.id,
    );
  }
  await unlinkProvider(app, userId, provider, userTokenStore);
}
