import { describe, expect, it } from "vitest";
import { create } from "@/chat/sandbox/snapshot/profile";
import { useAppContext } from "../../../fixtures/app-context";
import { pluginRuntime } from "../../../fixtures/plugin-runtime";

const testApp = useAppContext({
  ...pluginRuntime({
    runtimeDependencies: [
      { type: "system", package: "gh" },
      { type: "npm", package: "vercel", version: "latest" },
    ],
    runtimePostinstall: [{ cmd: "agent-browser", args: ["install"] }],
  }),
  env: { JUNIOR_SANDBOX_PROVIDER: "docker" },
});

describe("Docker snapshot runtime dependencies", () => {
  it("installs only the declared base packages and no postinstall commands", () => {
    const profile = create(testApp(), "node22");
    // Docker sandboxes keep only their small base, which leaves out Docker.
    expect(profile?.dependencies).toEqual([
      { type: "system", package: "ripgrep" },
      { type: "system", package: "gh" },
    ]);
    expect(profile?.postinstall).toEqual([]);
    expect(profile?.floating).toBe(false);
  });
});
