import { randomUUID } from "node:crypto";
import type {
  CredentialBroker,
  CredentialHeaderTransform,
  CredentialLease,
} from "@/chat/credentials/broker";
import { resolvePluginCommandEnv } from "@/chat/plugins/command-env";
import {
  pluginEnvValue,
  type PluginEnvSource,
} from "@/chat/plugins/plugin-env";
import type { PluginManifest } from "@/chat/plugins/types";

const MAX_LEASE_MS = 60 * 60 * 1000;
const ENV_PLACEHOLDER_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;

export function resolvePluginHeaderEnvRefs(
  app: PluginEnvSource,
  provider: string,
  headers: Record<string, string>,
  kind = "API header",
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => {
      const resolved = value.replace(ENV_PLACEHOLDER_RE, (_match, name) => {
        const envName = name as string;
        const envValue = pluginEnvValue(app, envName);
        if (!envValue) {
          throw new Error(
            `Missing ${envName} for ${kind} provider "${provider}"`,
          );
        }
        return envValue;
      });
      return [key, resolved];
    }),
  );
}

export function resolveApiHeaderTransforms(
  app: PluginEnvSource,
  manifest: PluginManifest,
): CredentialHeaderTransform[] {
  const { domains, apiHeaders } = manifest;
  if (!domains || !apiHeaders) {
    return [];
  }
  const resolvedHeaders = resolvePluginHeaderEnvRefs(
    app,
    manifest.name,
    apiHeaders,
  );
  return domains.map((domain) => ({
    domain,
    headers: resolvedHeaders,
  }));
}

export function createApiHeadersBroker(
  app: PluginEnvSource,
  manifest: PluginManifest,
): CredentialBroker {
  const provider = manifest.name;

  return {
    async issue(input): Promise<CredentialLease> {
      const headerTransforms = resolveApiHeaderTransforms(app, manifest);
      if (headerTransforms.length === 0) {
        throw new Error(`No API headers configured for plugin "${provider}"`);
      }
      return {
        id: randomUUID(),
        provider,
        env: resolvePluginCommandEnv(app, manifest),
        headerTransforms,
        expiresAt: new Date(Date.now() + MAX_LEASE_MS).toISOString(),
        metadata: {
          reason: input.reason,
        },
      };
    },
  };
}
