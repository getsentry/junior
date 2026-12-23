import { createHash, timingSafeEqual } from "node:crypto";
import type { StateAdapter } from "chat";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { createEncryptedState } from "@/chat/encryption/state";
import { mapBounded } from "@/fan-out";

const KEY_PREFIX = "junior:sign-in-tokens";
const INDEX_PREFIX = "junior:sign-in-tokens-index";
const INDEX_MAX_LENGTH = 100;
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

const signInTokensRecordSchema = z.strictObject({
  accessTokenSha256: z.string().nullable(),
});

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

function sha256(accessToken: string): Buffer {
  return createHash("sha256").update(accessToken, "utf8").digest();
}

export async function recordSignInTokens(
  app: SignInTokensApp,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<void> {
  await app.state.appendToList(
    indexKey(signIn.userId, signIn.provider),
    key(signIn),
    { maxLength: INDEX_MAX_LENGTH, ttlMs: TTL_MS },
  );
  await createEncryptedState(app, app.state).set(
    key(signIn),
    {
      accessTokenSha256:
        accessToken === undefined
          ? null
          : sha256(accessToken).toString("base64url"),
    },
    TTL_MS,
  );
}

export async function hasNewSignInTokens(
  app: SignInTokensApp,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<boolean> {
  if (accessToken === undefined) return false;
  const recorded = signInTokensRecordSchema.safeParse(
    await createEncryptedState(app, app.state).get(key(signIn)),
  );
  if (!recorded.success) return false;
  if (recorded.data.accessTokenSha256 === null) return true;
  const before = Buffer.from(recorded.data.accessTokenSha256, "base64url");
  const now = sha256(accessToken);
  return before.length === now.length && !timingSafeEqual(before, now);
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
