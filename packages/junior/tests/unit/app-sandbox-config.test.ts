import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { getSandboxResources } from "@/chat/sandbox/resources";
import { createTestApp } from "../fixtures/test-app";

describe("createApp sandbox config", () => {
  it("configures sandbox vCPUs", async () => {
    const created = await createTestApp({
      plugins: defineJuniorPlugins([]),
      sandbox: { vcpus: 4 },
    });

    expect(getSandboxResources(created.context)).toEqual({ vcpus: 4 });
  });

  it("rejects invalid sandbox vCPUs", async () => {
    await expect(
      createTestApp({
        plugins: defineJuniorPlugins([]),
        sandbox: { vcpus: 0 },
      }),
    ).rejects.toThrow("sandbox.vcpus must be a positive integer");
  });
});

describe("createApp experimental config", () => {
  it("opts into an experimental feature", async () => {
    const created = await createTestApp({
      plugins: defineJuniorPlugins([]),
      experimental: { "passive-routing": true },
    });

    expect(
      isExperimentalFeatureEnabled(created.context, "passive-routing"),
    ).toBe(true);
  });

  it("rejects unknown experimental feature keys", async () => {
    await expect(
      createTestApp({
        plugins: defineJuniorPlugins([]),
        experimental: {
          // @ts-expect-error intentional unknown key
          widgets: true,
        },
      }),
    ).rejects.toThrow(
      "experimental.widgets is not a known experimental feature",
    );
  });
});
