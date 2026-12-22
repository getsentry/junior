import type { AppContext } from "@/app/context-types";
import { createEncryptedState } from "@/chat/encryption/state";

const KEY_PREFIX = "junior:sign-in-tokens";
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

export async function recordSignInTokens(
  app: Pick<AppContext, "config" | "state">,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<void> {
  if (accessToken === undefined) {
    await app.state.delete(key(signIn));
    return;
  }
  await createEncryptedState(app, app.state).set(
    key(signIn),
    accessToken,
    TTL_MS,
  );
}

export async function hasNewSignInTokens(
  app: Pick<AppContext, "config" | "state">,
  signIn: SignInTokensKey,
  accessToken: string | undefined,
): Promise<boolean> {
  if (accessToken === undefined) return false;
  return (
    (await createEncryptedState(app, app.state).get(key(signIn))) !==
    accessToken
  );
}
