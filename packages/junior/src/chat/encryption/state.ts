import type { StateAdapter } from "chat";
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  UnreadableSecretError,
} from "@/chat/encryption/secret";
import { logWarn } from "@/chat/logging";
import type { BaseContext } from "@/base-context";
import { readLegacyThreadKeys } from "@/chat/state/legacy-thread-keys";

export interface EncryptedState {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlMs?: number): Promise<void>;
}

export interface EncryptedStateRead {
  stale: boolean;
  value: unknown;
}

function decode(
  app: Pick<BaseContext, "config">,
  key: string,
  envelope: string,
): EncryptedStateRead | undefined {
  let decrypted: { stale: boolean; text: string };
  try {
    decrypted = decryptSecret(app, envelope, key);
  } catch (error) {
    if (!(error instanceof UnreadableSecretError)) throw error;
    logWarn("encryption.secret.unreadable", { "error.type": error.reason });
    return undefined;
  }
  return {
    stale: decrypted.stale,
    value: readLegacyThreadKeys(JSON.parse(decrypted.text)),
  };
}

export function createEncryptedState(
  app: Pick<BaseContext, "config">,
  state: StateAdapter,
): EncryptedState {
  return {
    async get(key) {
      const stored = await state.get<unknown>(key);
      if (!isEncryptedSecret(stored)) return undefined;
      return decode(app, key, stored)?.value;
    },
    async set(key, value, ttlMs) {
      await state.set(
        key,
        encryptSecret(app, JSON.stringify(value), key),
        ttlMs,
      );
    },
  };
}

export async function readEncryptedState(
  app: Pick<BaseContext, "config">,
  state: StateAdapter,
  key: string,
): Promise<EncryptedStateRead | undefined> {
  const stored = await state.get<unknown>(key);
  if (stored === null || stored === undefined) return undefined;
  // TODO(dcramer): Delete after no plaintext credential keys remain.
  if (!isEncryptedSecret(stored)) return { stale: true, value: stored };
  return decode(app, key, stored);
}
