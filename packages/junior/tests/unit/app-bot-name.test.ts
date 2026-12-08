import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { createTestBuild } from "../fixtures/build";
import { createTestApp } from "../fixtures/test-app";

describe("createApp bot name", () => {
  it("uses the bot name of the juniorNitro() build over JUNIOR_BOT_NAME", async () => {
    const build = await createTestBuild({
      botName: "jr",
    });

    const created = await createTestApp({
      build,
      plugins: defineJuniorPlugins([]),
    });

    expect(created.context.config.bot.userName).toBe("jr");
    expect(created.context.config.bot.displayName).toBe("jr");
  });

  it("shows the build's display name on web pages and keeps the bot name", async () => {
    const build = await createTestBuild({
      botDisplayName: "Junior",
      botName: "jr",
    });

    const created = await createTestApp({
      build,
      plugins: defineJuniorPlugins([]),
    });

    expect(created.context.config.bot).toMatchObject({
      displayName: "Junior",
      userName: "jr",
    });
  });

  it("keeps JUNIOR_BOT_NAME without a juniorNitro() build", async () => {
    // createApp reads process.env. The test env sets JUNIOR_BOT_NAME from
    // apps/example/.env.example.
    expect(process.env["JUNIOR_BOT_NAME"]).toBe("junior-example");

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
