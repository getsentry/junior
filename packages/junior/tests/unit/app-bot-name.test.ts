import { afterEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { createTestBuild } from "../fixtures/build";
import { createTestApp } from "../fixtures/test-app";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createApp bot name", () => {
  it("uses the bot name of the juniorNitro() build over JUNIOR_BOT_NAME", async () => {
    vi.stubEnv("JUNIOR_BOT_NAME", "junior");
    const build = await createTestBuild({
      botName: "jr",
    });

    const created = await createTestApp({
      build,
      plugins: defineJuniorPlugins([]),
    });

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
