import type { PluginManifest } from "@sentry/junior-plugin-api";
import { getDomain, getDomainWithoutSuffix, getHostname } from "tldts";
import * as z from "zod";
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

const commandInput = z.object({ command: z.string() });
const URLS = /[a-z][a-z\d+.-]*:\/\/[^\s"'`()<>|;,&\\]+/gi;
const BY_OWNER = { allowPrivateDomains: true };
const MIN_NAME_LENGTH = 3;

function commandHosts(input: unknown): string[] {
  const command = commandInput.safeParse(input).data?.command ?? "";
  const urls = command.match(URLS) ?? [];
  return [...new Set(urls.flatMap((url) => getHostname(url) ?? []))];
}

function plainName(name: string | null): string {
  return name?.replaceAll("-", "") ?? "";
}

export function lookAlikeHosts(
  input: unknown,
  { hosts, organizationDomains, placeholders }: SandboxFacts,
): string[] {
  const names = organizationDomains
    .map((domain) => plainName(getDomainWithoutSuffix(domain, BY_OWNER)))
    .filter((name) => name.length >= MIN_NAME_LENGTH);
  const known = new Set(
    [
      ...organizationDomains,
      ...[...hosts, ...placeholders].flatMap(({ domains }) => domains),
    ].map((domain) => getDomain(domain, BY_OWNER)),
  );
  return commandHosts(input).filter((host) => {
    const registered = plainName(getDomainWithoutSuffix(host));
    return (
      names.some((name) => registered.includes(name)) &&
      !known.has(getDomain(host, BY_OWNER))
    );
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
