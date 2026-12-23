import type { PluginManifest } from "@sentry/junior-plugin-api";
import type { ReviewRequest } from "@/chat/guardian/guardian";
import { manifestDomains } from "@/chat/sandbox/egress/policy";

type SandboxFacts = NonNullable<ReviewRequest["sandbox"]>;

export function credentialPlaceholders(
  manifests: readonly PluginManifest[],
): SandboxFacts["placeholders"] {
  return manifests.flatMap((manifest) => {
    const credentials = manifest.credentials;
    return credentials?.type === "oauth-bearer" && credentials.authTokenEnv
      ? [{ env: credentials.authTokenEnv, domains: [...credentials.domains] }]
      : [];
  });
}

export function sandboxFacts(
  manifests: readonly PluginManifest[],
  organizationDomains: readonly string[],
): SandboxFacts {
  return {
    organizationDomains: [...organizationDomains],
    placeholders: credentialPlaceholders(manifests),
    hosts: manifests.flatMap((manifest) => {
      const domains = manifestDomains(manifest);
      return manifest.domainsAudience && domains.length > 0
        ? [{ domains, audience: manifest.domainsAudience }]
        : [];
    }),
  };
}
