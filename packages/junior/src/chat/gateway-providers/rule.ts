export function gatewayOnlyProviders(
  enabled: readonly string[] | null,
  served: readonly string[],
): string[] | undefined {
  if (enabled === null) return undefined;
  const only = served.filter((provider) => enabled.includes(provider));
  return only.length > 0 && only.length < served.length ? only : undefined;
}
