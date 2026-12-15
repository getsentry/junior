/**
 * What Guardian knows about the Sandbox when it reviews a shell command
 * (`placeholders` and `command-hosts` in `design/guardian.md`). Guardian
 * judges a command, also a push, from its text (`sandbox-boundary`).
 */
import type { PluginManifest } from "@sentry/junior-plugin-api";
import type { ReviewRequest } from "@/chat/guardian/guardian";
import { manifestDomains } from "@/chat/sandbox/egress/policy";

type SandboxFacts = NonNullable<ReviewRequest["sandbox"]>;

/** Credential placeholders that the installed plugins put in the Sandbox. */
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

/**
 * The Sandbox facts for a batch with a shell command: the credential
 * placeholders, and the domains of each plugin that gives their audience.
 */
export function sandboxFacts(
  manifests: readonly PluginManifest[],
): SandboxFacts {
  return {
    placeholders: credentialPlaceholders(manifests),
    hosts: manifests.flatMap((manifest) => {
      const domains = manifestDomains(manifest);
      return manifest.domainsAudience && domains.length > 0
        ? [{ domains, audience: manifest.domainsAudience }]
        : [];
    }),
  };
}
