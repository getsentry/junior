import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { StateAdapter } from "chat";
import { ProviderCredentialRouter } from "@/chat/capabilities/router";
import type {
  CredentialBroker,
  CredentialLease,
} from "@/chat/credentials/broker";
import type { CredentialContext } from "@/chat/credentials/context";
import { withLegacyWebTokens } from "@/chat/credentials/legacy-web-tokens";
import { StateAdapterTokenStore } from "@/chat/credentials/state-adapter-token-store";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";

const sandboxEgressRouters = new WeakMap<
  StateAdapter,
  ProviderCredentialRouter
>();

export function createUserTokenStore(
  app: Pick<BaseContext, "config" | "sql" | "state">,
): UserTokenStore {
  return withLegacyWebTokens(app, new StateAdapterTokenStore(app, app.state));
}

function createProviderCredentialRouter(
  app: Pick<BaseContext, "config" | "state"> & Pick<PluginsContext, "catalog">,
  userTokenStore: UserTokenStore,
): ProviderCredentialRouter {
  const brokersByProvider: Record<string, CredentialBroker> = {};

  for (const plugin of app.catalog.getProviders()) {
    const { name } = plugin.manifest;
    if (!plugin.manifest.credentials && !plugin.manifest.apiHeaders) {
      continue;
    }
    brokersByProvider[name] = app.catalog.createBroker(app, name, {
      userTokenStore,
    });
  }

  return new ProviderCredentialRouter({ brokersByProvider });
}

function getSandboxEgressRouter(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
): ProviderCredentialRouter {
  const stateAdapter = app.state;
  let router = sandboxEgressRouters.get(stateAdapter);
  if (!router) {
    router = createProviderCredentialRouter(
      app,
      withLegacyWebTokens(app, new StateAdapterTokenStore(app, stateAdapter)),
    );
    sandboxEgressRouters.set(stateAdapter, router);
  }
  return router;
}

export async function issueProviderCredentialLease(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  input: {
    context: CredentialContext;
    operation?: string;
    provider: string;
    reason: string;
  },
): Promise<CredentialLease> {
  return await getSandboxEgressRouter(app).issue(input);
}
