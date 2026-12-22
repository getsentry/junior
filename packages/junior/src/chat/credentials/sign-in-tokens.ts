import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import {
  createEncryptionKeyring,
  type EncryptionKeyring,
} from "@/chat/encryption/keyring";
import { mapBounded } from "@/fan-out";

const KEY_PREFIX = "junior:sign-in-tokens";
const INDEX_PREFIX = "junior:sign-in-tokens-index";
const INDEX_MAX_LENGTH = 100;
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SignInTokensKey = {
  turnId: string;
  kind: "mcp" | "plugin";
  provider: string;
  userId: string;
};

function key({ turnId, kind, provider, userId }: SignInTokensKey): string {
  return `${KEY_PREFIX}:${turnId}:${kind}:${provider}:${userId}`;
}

function indexKey(userId: string, provider: string): string {
  return `${INDEX_PREFIX}:${provider}:${userId}`;
}

type SignInTokensApp = Pick<AppContext, "config"> & { state: StateAdapter };

function digest(key: Buffer, accessToken: string): Buffer {
  const macKey = Buffer.from(hkdfSync("sha256", key, "", KEY_PREFIX, 32));
  return createHmac("sha256", macKey).update(accessToken, "utf8").digest();
}

function keyring(app: Pick<AppContext, "config">): EncryptionKeyring {
  return createEncryptionKeyring(app.config.encryption);
}

export async function recordSignInTokens(
  app: SignInTokensApp,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<void> {
  if (accessToken === undefined) {
    await app.state.delete(key(signIn));
    return;
  }
  await app.state.appendToList(
    indexKey(signIn.userId, signIn.provider),
    key(signIn),
    { maxLength: INDEX_MAX_LENGTH, ttlMs: TTL_MS },
  );
  const { id, key: secret } = keyring(app).active;
  await app.state.set(
    key(signIn),
    `${id}:${digest(secret, accessToken).toString("base64url")}`,
    TTL_MS,
  );
}

export async function hasNewSignInTokens(
  app: SignInTokensApp,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<boolean> {
  if (accessToken === undefined) return false;
  const recorded = await app.state.get<unknown>(key(signIn));
  if (typeof recorded !== "string") return true;
  const split = recorded.lastIndexOf(":");
  const keyId = recorded.slice(0, split);
  const match = keyring(app).keys.find(({ id }) => id === keyId);
  if (split < 0 || !match) return true;
  const before = Buffer.from(recorded.slice(split + 1), "base64url");
  const now = digest(match.key, accessToken);
  return before.length !== now.length || !timingSafeEqual(before, now);
}

export async function deleteSignInTokens(
  app: { state: StateAdapter },
  signIn: SignInTokensKey,
): Promise<void> {
  await app.state.delete(key(signIn));
}

export async function deleteUserSignInTokens(
  app: { state: StateAdapter },
  userId: string,
  provider: string,
): Promise<void> {
  const index = indexKey(userId, provider);
  const keys = new Set(await app.state.getList<string>(index));
  await mapBounded([...keys], (stored) => app.state.delete(stored));
  await app.state.delete(index);
}
