// Junior's rule for which inputs share a core Turn. Inputs from one Actor and
// one Source kind share a Turn, so a Turn acts for one Actor and never mixes
// Sources. Core only compares the key. A Source kind has no colon, so two
// Actor-and-Source pairs never get the same key.
/** The group key of an input of this Actor Identity, Source and partition. */
export function turnGroupKey(
  actorIdentityId: string,
  source: { kind: string },
  partition?: string,
): string {
  const key = `${actorIdentityId}:${source.kind}`;
  return partition ? `${key}:${partition}` : key;
}
