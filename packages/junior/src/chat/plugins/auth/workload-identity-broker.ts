import { randomUUID } from "node:crypto";
import type { CredentialBroker } from "@/chat/credentials/broker";
import { mintWorkloadIdentityToken } from "@/chat/plugins/auth/workload-identity";
import { resolvePluginCommandEnv } from "@/chat/plugins/command-env";
import type { PluginEnvSource } from "@/chat/plugins/plugin-env";
import { workloadIdentityHeader } from "../workload-identity-manifest";
import type { PluginManifest, WorkloadIdentityCredentials } from "../types";

export function createWorkloadIdentityBroker(
  app: PluginEnvSource,
  manifest: PluginManifest,
  credentials: WorkloadIdentityCredentials,
): CredentialBroker {
  const header = workloadIdentityHeader(credentials);
  return {
    async issue(input) {
      const minted = await mintWorkloadIdentityToken(
        manifest.name,
        credentials,
      );
      return {
        id: randomUUID(),
        provider: manifest.name,
        env: resolvePluginCommandEnv(app, manifest),
        headerTransforms: credentials.domains.map((domain) => ({
          domain,
          headers: { [header]: `Bearer ${minted.token}` },
        })),
        expiresAt: new Date(minted.expiresAtMs).toISOString(),
        metadata: { reason: input.reason },
      };
    },
  };
}
