import { describe, expect, it } from "vitest";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("deployment commit SHA", () => {
  it("returns version from VERCEL_GIT_COMMIT_SHA", () => {
    const configured = useConfig(testApp(), {
      deployment: { commitSha: "abc123" },
    });
    expect(configured.config.deployment.commitSha).toBe("abc123");
  });

  it("omits version when VERCEL_GIT_COMMIT_SHA is missing", () => {
    const configured = useConfig(
      testApp(),
      {},
      { VERCEL_GIT_COMMIT_SHA: undefined },
    );
    expect(configured.config.deployment.commitSha).toBeUndefined();
  });

  it("treats blank VERCEL_GIT_COMMIT_SHA as missing", () => {
    const configured = useConfig(
      testApp(),
      {},
      { VERCEL_GIT_COMMIT_SHA: "   " },
    );
    expect(configured.config.deployment.commitSha).toBeUndefined();
  });
});
