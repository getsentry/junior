export function turnGroupKey(
  actorIdentityId: string,
  source: { kind: string },
  partition?: string,
): string {
  const key = `${actorIdentityId}:${source.kind}`;
  return partition ? `${key}:${partition}` : key;
}
