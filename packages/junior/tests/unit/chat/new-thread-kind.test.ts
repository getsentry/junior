import { describe, expect, it } from "vitest";
import { newThreadKind } from "@/chat/configuration/validation";

describe("newThreadKind", () => {
  it("is off unless a channel or the install default opts in", () => {
    expect(newThreadKind(undefined, {})).toBe("thread");
    expect(newThreadKind(undefined, { "thread.kind": "lead" })).toBe("lead");
    expect(newThreadKind("lead", {})).toBe("lead");
  });

  it("lets a channel opt out of the install default", () => {
    expect(newThreadKind("thread", { "thread.kind": "lead" })).toBe("thread");
  });

  it("ignores a value that is not a Thread kind", () => {
    expect(newThreadKind(true, { "thread.kind": "lead" })).toBe("lead");
    expect(newThreadKind(undefined, { "thread.kind": "yes" })).toBe("thread");
  });
});
