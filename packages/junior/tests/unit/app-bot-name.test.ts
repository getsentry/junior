import { afterEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { mockBuiltSystemPrompts } from "../fixtures/built-system-prompts";
import { createTestApp } from "../fixtures/test-app";

afterEach(() => {
  vi.doUnmock("#junior/config");
  vi.doUnmock("#junior/system-prompts");
  vi.unstubAllEnvs();
});

describe("createApp bot name", () => {
  it("uses the bot name of the juniorNitro() build over JUNIOR_BOT_NAME", async () => {
    vi.stubEnv("JUNIOR_BOT_NAME", "junior");
    vi.doMock("#junior/config", () => ({
      botName: "jr",
      createDashboardApp: undefined,
      functionMaxDurationSeconds: undefined,
      dashboard: undefined,
      pluginSet: defineJuniorPlugins([]),
      plugins: undefined,
      pluginRuntimeRegistrations: [],
    }));
    mockBuiltSystemPrompts("jr");

    const created = await createTestApp({ plugins: defineJuniorPlugins([]) });

    expect(created.context.config.bot.userName).toBe("jr");
  });

  it("keeps JUNIOR_BOT_NAME without a juniorNitro() build", async () => {
    vi.stubEnv("JUNIOR_BOT_NAME", "junior-example");

    const created = await createTestApp({ plugins: defineJuniorPlugins([]) });

    expect(created.context.config.bot.userName).toBe("junior-example");
  });

  it("rejects the removed botName option", async () => {
    // A JavaScript host can still pass the removed option.
    const options = { botName: "jr", plugins: defineJuniorPlugins([]) };

    await expect(createTestApp(options)).rejects.toThrow(
      "createApp({ botName }) was removed; set botName in juniorNitro() instead",
    );
  });
});
