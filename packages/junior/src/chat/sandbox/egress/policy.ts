import type { TracePropagationHeaders } from "@/chat/logging";
import {
  shouldPropagateSandboxEgressTrace,
  type SandboxEgressTracePropagationConfig,
} from "@/chat/sandbox/egress/tracing";
import { resolveAuthTokenPlaceholder } from "@/chat/plugins/auth/auth-token-placeholder";
import { resolvePluginCommandEnv } from "@/chat/plugins/command-env";
import type { PluginManifest } from "@/chat/plugins/types";
import type { SandboxNetworkPolicy } from "@/chat/sandbox/workspace";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";

export function matchesSandboxEgressDomain(
  host: string,
  domain: string,
): boolean {
  return host.toLowerCase() === domain.toLowerCase();
}

export function manifestDomains(
  manifest: Pick<PluginManifest, "credentials" | "domains">,
): string[] {
  const domains = new Set([
    ...(manifest.credentials?.domains ?? []),
    ...(manifest.domains ?? []),
  ]);
  return [...domains].sort((left, right) => left.localeCompare(right));
}

function providerEntries(
  app: Pick<PluginsContext, "catalog">,
): Array<{ provider: string; domains: string[] }> {
  return app.catalog
    .getProviders()
    .map((plugin) => ({
      provider: plugin.manifest.name,
      domains: manifestDomains(plugin.manifest),
    }))
    .filter((entry) => entry.domains.length > 0)
    .sort((left, right) => left.provider.localeCompare(right.provider));
}

export function resolveSandboxEgressProviderForHost(
  app: Pick<PluginsContext, "catalog">,
  host: string,
): string | undefined {
  return providerEntries(app).find((entry) =>
    entry.domains.some((domain) => matchesSandboxEgressDomain(host, domain)),
  )?.provider;
}

export function buildSandboxEgressNetworkPolicy(
  app: Pick<PluginsContext, "catalog">,
  input?: {
    credentialHosts?: readonly string[] | undefined;
    credentialToken?: string;
    traceConfig?: SandboxEgressTracePropagationConfig | undefined;
    traceHeaders?: TracePropagationHeaders | undefined;
  },
): Exclude<SandboxNetworkPolicy, "allow-all"> {
  const credentialToken = input?.credentialToken;
  const credentialHosts = input?.credentialHosts;
  const credentialDomains = credentialToken
    ? [...new Set(providerEntries(app).flatMap((entry) => entry.domains))]
        .filter(
          (domain) =>
            !credentialHosts ||
            credentialHosts.some((host) =>
              matchesSandboxEgressDomain(host, domain),
            ),
        )
        .sort((left, right) => left.localeCompare(right))
    : [];
  const traceHeaders = Object.fromEntries(
    Object.entries(input?.traceHeaders ?? {}).filter(
      ([, value]) => typeof value === "string" && value.trim(),
    ),
  );
  const traceDomains =
    Object.keys(traceHeaders).length > 0
      ? [...new Set(input?.traceConfig?.domains ?? [])]
          .filter(
            (domain) =>
              !credentialDomains.includes(domain) &&
              shouldPropagateSandboxEgressTrace(domain, input?.traceConfig),
          )
          .sort((left, right) => left.localeCompare(right))
      : [];

  return {
    ...(credentialToken && credentialDomains.length > 0
      ? { credentialEgress: { credentialToken, domains: credentialDomains } }
      : undefined),
    ...(traceDomains.length > 0
      ? { traceHeaders: { domains: traceDomains, headers: traceHeaders } }
      : undefined),
  };
}

export async function resolveSandboxCommandEnvironment(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "catalog">,
): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const plugin of app.catalog
    .getProviders()
    .sort((left, right) =>
      left.manifest.name.localeCompare(right.manifest.name),
    )) {
    Object.assign(env, resolvePluginCommandEnv(app, plugin.manifest));
    const credentials = plugin.manifest.credentials;
    if (credentials?.type === "oauth-bearer" && credentials.authTokenEnv) {
      env[credentials.authTokenEnv] = resolveAuthTokenPlaceholder(credentials);
    }
  }
  return env;
}
