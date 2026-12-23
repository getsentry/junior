import { describe, expect, it } from "vitest";
import { signInRequestListSchema } from "@/api/schema";

describe("signInRequestListSchema", () => {
  it("accepts any provider name that a plugin may have", () => {
    const signInRequest = {
      threadId: "thread-1",
      turnId: "turn-1",
      kind: "plugin",
      provider: `p${"-x".repeat(64)}`,
      label: "Long Plugin",
      requestedAtMs: 0,
    };

    expect(
      signInRequestListSchema.parse({ signInRequests: [signInRequest] }),
    ).toEqual({ signInRequests: [signInRequest] });
  });
});
