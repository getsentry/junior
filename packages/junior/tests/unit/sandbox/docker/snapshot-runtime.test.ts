import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["JUNIOR_SANDBOX_PROVIDER"] = "docker";
});

vi.mock("@/chat/sandbox/runtime-dependencies", () => ({
  GLOBAL_RUNTIME_DEPENDENCIES: [
    { type: "system", package: "docker" },
    { type: "system", package: "ripgrep" },
  ],
  GLOBAL_RUNTIME_POSTINSTALL: [{ cmd: "install", args: ["docker-compose"] }],
}));

import { create } from "@/chat/sandbox/snapshot/profile";
import { installPluginRuntime } from "../../../fixtures/plugin-runtime";

beforeEach(() => {
  installPluginRuntime({
    runtimeDependencies: [
      { type: "system", package: "gh" },
      { type: "npm", package: "vercel", version: "latest" },
    ],
    runtimePostinstall: [{ cmd: "agent-browser", args: ["install"] }],
  });
});

describe("Docker snapshot runtime dependencies", () => {
  it("installs only the declared base packages and no postinstall commands", () => {
    const profile = create(getAppContext(), "node22");
    expect(profile?.dependencies).toEqual([
      { type: "system", package: "ripgrep" },
      { type: "system", package: "gh" },
    ]);
    expect(profile?.postinstall).toEqual([]);
    expect(profile?.floating).toBe(false);
  });
});
