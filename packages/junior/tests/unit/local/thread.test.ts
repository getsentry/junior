import { describe, expect, it } from "vitest";
import { normalizeLocalThreadId } from "@/chat/local/thread";

describe("local conversation ids", () => {
  it("normalizes generated run slugs into local conversation ids scoped by cwd", () => {
    expect(
      normalizeLocalThreadId({
        alias: "run-550e8400-e29b-41d4-a716-446655440000",
        cwd: "/tmp/junior-local-one",
      }),
    ).toMatch(/^local:[a-f0-9]{12}:run-550e8400-e29b-41d4-a716-446655440000$/);
    expect(
      normalizeLocalThreadId({
        alias: "run-550e8400-e29b-41d4-a716-446655440000",
        cwd: "/tmp/junior-local-two",
      }),
    ).not.toBe(
      normalizeLocalThreadId({
        alias: "run-550e8400-e29b-41d4-a716-446655440000",
        cwd: "/tmp/junior-local-one",
      }),
    );
  });

  it("rejects invalid generated slugs", () => {
    expect(normalizeLocalThreadId({ alias: "" })).toBeUndefined();
    expect(normalizeLocalThreadId({ alias: "../demo" })).toBeUndefined();
    expect(
      normalizeLocalThreadId({ alias: "demo with spaces" }),
    ).toBeUndefined();
  });
});
