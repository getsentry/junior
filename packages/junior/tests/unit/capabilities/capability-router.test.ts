import { describe, expect, it } from "vitest";
import { ProviderCredentialRouter } from "@/chat/capabilities/router";

const USER_CREDENTIAL_CONTEXT = {
  actor: { type: "user" as const, userId: "U123" },
};

describe("provider credential router", () => {
  it("rejects when the provider broker is not registered", async () => {
    const router = new ProviderCredentialRouter({
      brokersByProvider: {},
    });

    await expect(
      router.issue({
        context: USER_CREDENTIAL_CONTEXT,
        provider: "github",
        reason: "test",
      }),
    ).rejects.toThrow("No credential broker registered for provider: github");
  });
});
