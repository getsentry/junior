import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { setupJuniorNitro } from "@/build/nitro-setup";

// `deps:check` checks that the build does not load `@/chat/config`.

const tempDirs: string[] = [];

afterEach(async () => {
  for (const tempDir of tempDirs.splice(0)) {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

it("builds the virtual modules without runtime configuration", async () => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "junior-nitro-build-env-"),
  );
  tempDirs.push(tempRoot);
  await fs.writeFile(
    path.join(tempRoot, "plugins.mjs"),
    "export const plugins = { packageNames: [], registrations: [] };\n",
    "utf8",
  );
  const virtual: Record<string, (() => Promise<string>) | string> = {};

  setupJuniorNitro(
    {
      hooks: { hook() {} },
      options: {
        output: { serverDir: path.join(tempRoot, ".output", "server") },
        rootDir: tempRoot,
        vercel: {},
        virtual,
      },
    } as never,
    { botDisplayName: "Junior", botName: "jr", plugins: "./plugins" },
    {},
  );
  const rendered = await Promise.all(
    ["#junior/config", "#junior/system-prompts"].map(async (id) => {
      const template = virtual[id];
      return typeof template === "function" ? template() : template;
    }),
  );

  expect(rendered).toEqual([
    expect.stringMatching(
      /export const botName = "jr";\nexport const botDisplayName = "Junior";/,
    ),
    expect.stringContaining("export const systemPrompts = "),
  ]);
});
