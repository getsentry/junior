import type { EncryptionConfig } from "@/config";

interface EncryptionKey {
  id: string;
  key: Buffer;
}

export interface EncryptionKeyring {
  active: EncryptionKey;
  keys: readonly EncryptionKey[];
}

export function createEncryptionKeyring(
  config: EncryptionConfig,
): EncryptionKeyring {
  const keys = config.keys.map(({ id, key }) => ({
    id,
    key: Buffer.from(key, "base64"),
  }));
  const active = keys.find((key) => key.id === config.activeKeyId);
  if (!active) {
    throw new Error(
      `Active encryption key "${config.activeKeyId}" is not in the keyring`,
    );
  }
  return { active, keys };
}
