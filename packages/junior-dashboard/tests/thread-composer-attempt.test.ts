import { describe, expect, it } from "vitest";

import { threadAttemptForSubmit } from "../src/client/threads/ThreadComposer";

describe("conversationAttemptForSubmit", () => {
  it("reuses the key when the trimmed text matches the last attempt", () => {
    const current = {
      idempotencyKey: "attempt-1",
      lastSubmittedText: "Continue in Junior",
    };

    expect(threadAttemptForSubmit(current, "Continue in Junior")).toBe(current);
  });

  it("mints a new key when the trimmed text changes", () => {
    const current = {
      idempotencyKey: "attempt-1",
      lastSubmittedText: "Continue in Junior",
    };

    const next = threadAttemptForSubmit(current, "Continue in Junior!");
    expect(next.lastSubmittedText).toBe("Continue in Junior!");
    expect(next.idempotencyKey).not.toBe(current.idempotencyKey);
    expect(next.idempotencyKey).toBeTruthy();
  });

  it("mints a new key for a send with comments", () => {
    // The page can change a comment and keep the text, so the same key
    // would drop the change as a duplicate.
    const current = {
      idempotencyKey: "attempt-1",
      lastSubmittedText: "Continue in Junior",
    };

    const next = threadAttemptForSubmit(
      current,
      "Continue in Junior",
      undefined,
      true,
    );
    expect(next.idempotencyKey).not.toBe(current.idempotencyKey);
  });
});
