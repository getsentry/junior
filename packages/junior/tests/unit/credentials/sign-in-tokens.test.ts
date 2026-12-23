import { describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import {
  hasNewSignInTokens,
  recordSignInTokens,
  type SignInTokensKey,
} from "@/chat/credentials/sign-in-tokens";
import { createEncryptedState } from "@/chat/encryption/state";
import { useAppContext } from "../../fixtures/app-context";
import { patchConfig } from "../../fixtures/config";

const testApp = useAppContext();

const WAIT: SignInTokensKey = {
  turnId: "turn-1",
  kind: "plugin",
  provider: "github",
  userId: "U1",
};

const stateKey = ({ turnId, kind, provider, userId }: SignInTokensKey) =>
  `junior:sign-in-tokens:${turnId}:${kind}:${provider}:${userId}`;

function withActiveKey(app: AppContext, activeKeyId: string): AppContext {
  return patchConfig(app, {
    encryption: { ...app.config.encryption, activeKeyId },
  });
}

function withoutKey(app: AppContext, keyId: string): AppContext {
  const { encryption } = app.config;
  return patchConfig(app, {
    encryption: {
      ...encryption,
      keys: encryption.keys.filter(({ id }) => id !== keyId),
    },
  });
}

function withNewSecret(app: AppContext, keyId: string): AppContext {
  const { encryption } = app.config;
  return patchConfig(app, {
    encryption: {
      ...encryption,
      keys: encryption.keys.map((entry) =>
        entry.id === keyId
          ? { id: keyId, key: Buffer.alloc(32, 7).toString("base64") }
          : entry,
      ),
    },
  });
}

async function storeRecord(wait: SignInTokensKey, record: unknown) {
  await createEncryptedState(testApp(), testApp().state).set(
    stateKey(wait),
    record,
  );
}

describe("hasNewSignInTokens", () => {
  it("finds new tokens only when the access token changed since the wait started", async () => {
    await recordSignInTokens(testApp(), WAIT, "token-1");

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
    await expect(hasNewSignInTokens(testApp(), WAIT, "token-2")).resolves.toBe(
      true,
    );
    await expect(hasNewSignInTokens(testApp(), WAIT, undefined)).resolves.toBe(
      false,
    );
  });

  it("finds new tokens when the wait started with none", async () => {
    await recordSignInTokens(testApp(), WAIT, undefined);

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      true,
    );
  });

  it("finds no new tokens when the wait has no record", async () => {
    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
  });

  it("compares with the key the record was made under after a rotation", async () => {
    await recordSignInTokens(
      withActiveKey(testApp(), "test-old"),
      WAIT,
      "token-1",
    );

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
    await expect(hasNewSignInTokens(testApp(), WAIT, "token-2")).resolves.toBe(
      true,
    );
  });

  it("finds no new tokens when the record's key is no longer in the keyring", async () => {
    await recordSignInTokens(
      withActiveKey(testApp(), "test-old"),
      WAIT,
      "token-1",
    );

    await expect(
      hasNewSignInTokens(withoutKey(testApp(), "test-old"), WAIT, "token-2"),
    ).resolves.toBe(false);
  });

  it("finds no new tokens when the record's key id now has a different secret", async () => {
    await recordSignInTokens(testApp(), WAIT, "token-1");

    await expect(
      hasNewSignInTokens(withNewSecret(testApp(), "test"), WAIT, "token-1"),
    ).resolves.toBe(false);
  });

  it("finds no new tokens when Junior did not encrypt the record", async () => {
    await testApp().state.set(
      stateKey(WAIT),
      `test:${Buffer.alloc(32, 1).toString("base64url")}`,
    );

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
  });

  it("finds no new tokens when the record is malformed", async () => {
    await storeRecord(WAIT, { accessTokenSha256: 1 });

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
  });

  it("finds no new tokens when the recorded digest has the wrong length", async () => {
    await storeRecord(WAIT, {
      accessTokenSha256: Buffer.alloc(16, 1).toString("base64url"),
    });

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-1")).resolves.toBe(
      false,
    );
  });

  it("finds no new tokens when another wait's record is copied to this wait", async () => {
    const other = { ...WAIT, turnId: "turn-2" };
    await recordSignInTokens(testApp(), other, "token-1");
    await testApp().state.set(
      stateKey(WAIT),
      await testApp().state.get(stateKey(other)),
    );

    await expect(hasNewSignInTokens(testApp(), WAIT, "token-2")).resolves.toBe(
      false,
    );
  });
});
