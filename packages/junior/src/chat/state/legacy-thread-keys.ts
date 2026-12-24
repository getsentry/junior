// TODO(dcramer): Delete when no stored value has Conversation keys.
const LEGACY_KEY = /^(.*?)([cC])onversationId(s?)$/;

function threadKey(key: string): string | undefined {
  const match = LEGACY_KEY.exec(key);
  if (!match) return undefined;
  return `${match[1]}${match[2] === "c" ? "t" : "T"}hreadId${match[3]}`;
}

function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function mapArray(
  value: unknown[],
  map: (item: unknown) => unknown,
): unknown[] {
  let changed = false;
  const items = value.map((item) => {
    const next = map(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? items : value;
}

export function readLegacyThreadKeys<T>(value: T): T;
export function readLegacyThreadKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return mapArray(value, readLegacyThreadKeys);
  }
  if (!isPlainObject(value)) return value;
  const entries: [string, unknown][] = Object.entries(value);
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of entries) {
    const next = readLegacyThreadKeys(item);
    const renamed = threadKey(key);
    if (renamed) {
      copy ??= { ...value };
      delete copy[key];
      if (!(renamed in value)) copy[renamed] = next;
    } else if (next !== item) {
      copy ??= { ...value };
      copy[key] = next;
    }
  }
  return copy ?? value;
}
