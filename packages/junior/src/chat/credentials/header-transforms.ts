import type { CredentialHeaderTransform } from "@/chat/credentials/broker";

export function mergeHeaderTransforms(
  transforms: CredentialHeaderTransform[],
): CredentialHeaderTransform[] {
  const byDomain = new Map<string, Record<string, string>>();
  for (const transform of transforms) {
    byDomain.set(transform.domain, {
      ...(byDomain.get(transform.domain) ?? {}),
      ...transform.headers,
    });
  }
  return [...byDomain.entries()].map(([domain, headers]) => ({
    domain,
    headers,
  }));
}
