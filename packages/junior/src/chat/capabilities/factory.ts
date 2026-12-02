import type { AppContext } from "@/app/context-types";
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

/** Create the user token store used by OAuth-backed credential brokers. */
export function createUserTokenStore(
  app: Pick<AppContext, "config" | "sql" | "state">,
): UserTokenStore {
  return withLegacyWebTokens(app, new StateAdapterTokenStore(app, app.state));
}

function createProviderCredentialRouter(
  app: Pick<AppContext, "catalog" | "config" | "state">,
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
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state">,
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

/** Issue one provider credential lease for host-side sandbox egress proxying. */
export async function issueProviderCredentialLease(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state">,
  input: {
    context: CredentialContext;
    operation?: string;
    provider: string;
    reason: string;
  },
): Promise<CredentialLease> {
  return await getSandboxEgressRouter(app).issue(input);
}
