import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/core/fan-out";
import { randomBytes } from "node:crypto";
import type { WebActor } from "@/chat/actor";
import { hasRequiredOAuthScope } from "@/chat/credentials/oauth-scope";
import { unlinkProvider } from "@/chat/credentials/unlink-provider";
import { deleteProviderIdentityForUser } from "@/chat/identities/sql";
import type {
  StoredTokens,
  UserTokenStore,
} from "@/chat/credentials/user-token-store";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import { startOAuthFlow } from "@/chat/oauth-flow";
import type { PluginDefinition } from "@/chat/plugins/types";

/** One plugin account that a user can connect and disconnect. */
export interface Connection {
  provider: string;
  displayName: string;
  description: string;
  account?: { label: string; url?: string };
  connected: boolean;
}

/** Return stored OAuth tokens only when they still carry the manifest scope. */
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

function connectablePlugin(
  app: Pick<AppContext, "catalog">,
  provider: string,
): PluginDefinition | undefined {
  const plugin = app.catalog.getDefinition(provider);
  return plugin?.manifest.oauth ? plugin : undefined;
}

/** List OAuth plugins and the user's connection state for each one. */
export async function listConnections(
  app: Pick<AppContext, "catalog">,
  userId: string,
  userTokenStore: UserTokenStore,
): Promise<Connection[]> {
  const plugins = app.catalog
    .getProviders()
    .filter((plugin) => Boolean(plugin.manifest.oauth));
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
      connected: Boolean(tokens),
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

/** True when the provider is an installed plugin with user OAuth. */
export function isConnectableProvider(
  app: Pick<AppContext, "catalog">,
  provider: string,
): boolean {
  return Boolean(connectablePlugin(app, provider));
}

/**
 * Start OAuth for a dashboard viewer and return the provider authorization URL.
 * The callback stores tokens under the viewer's web actor id.
 */
export async function startConnection(
  app: Pick<AppContext, "catalog" | "config" | "state">,
  provider: string,
  actor: WebActor,
): Promise<
  { ok: true; authorizationUrl: string } | { ok: false; error: string }
> {
  let request: OAuthAuthorizationRequest | undefined;
  const result = await startOAuthFlow(app, provider, {
    actorId: actor.userId,
    actor,
    authorization: {
      createState: async () => randomBytes(32).toString("hex"),
      deliver: (next) => {
        request = next;
      },
    },
  });
  if (!result.ok) return result;
  if (!request) {
    throw new Error("OAuth flow finished without an authorization request");
  }
  return { ok: true, authorizationUrl: request.authorizationUrl };
}

/**
 * Remove the viewer's stored connection for one provider and the provider
 * identity that the connection linked to the viewer's User.
 */
export async function disconnectConnection(
  app: Pick<AppContext, "config" | "sql" | "state">,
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
