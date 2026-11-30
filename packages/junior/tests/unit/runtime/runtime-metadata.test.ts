import { afterEach, describe, expect, it, vi } from "vitest";
import { getAppContext } from "@/app/context";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

describe("deployment commit SHA", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns version from VERCEL_GIT_COMMIT_SHA", () => {
    useConfig({ deployment: { commitSha: "abc123" } });
    expect(getAppContext().config.deployment.commitSha).toBe("abc123");
  });

  it("omits version when VERCEL_GIT_COMMIT_SHA is missing", () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);
    useConfig();
    expect(getAppContext().config.deployment.commitSha).toBeUndefined();
  });

  it("treats blank VERCEL_GIT_COMMIT_SHA as missing", () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "   ");
    useConfig();
    expect(getAppContext().config.deployment.commitSha).toBeUndefined();
  });
});
