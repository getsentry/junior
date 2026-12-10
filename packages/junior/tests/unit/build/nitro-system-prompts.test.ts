import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { afterEach, describe, expect, it } from "vitest";
import { getPluginSystemPromptContributions } from "@/chat/plugins/system-prompt-hook";
import { buildPluginSystemPromptContributions } from "@/chat/prompt";
import {
  buildDeploymentSystemPrompt,
  readDeploymentPersonality,
} from "@/chat/system-prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type {
  BuiltSystemPrompts,
  SystemPromptTable,
} from "@/chat/system-prompt-table";
import { setupJuniorNitro } from "@/build/nitro-setup";
import type { Env } from "@/config/fields";
import type { JuniorNitroOptions } from "@/nitro";
import { useConfig } from "../../fixtures/config";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";

const testApp = useAppContext();

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "junior-nitro-system-prompts-"),
  );
  tempDirs.push(tempDir);
  return tempDir;
}

const PROMPT_MODES: PromptMode[] = [
  "automation",
  "child_agent",
  "conversation",
  "lead",
  "thread",
];

/** A plugin that the runtime registers, with its own system prompt guidance. */
const runtimeSystemPromptPlugin: PluginRegistration = {
  manifest: {
    name: "runtime-demo",
    displayName: "Runtime demo",
    description: "Demo",
  },
  hooks: { systemPrompt: () => [{ text: "Runtime guidance" }] },
};

/** Write `plugins.mjs` with one plugin that has the `systemPrompt` hook body. */
async function writeSystemPromptPlugin(
  tempRoot: string,
  hookBody: string,
): Promise<string> {
  const file = path.join(tempRoot, "plugins.mjs");
  await fs.writeFile(
    file,
    [
      "export const plugins = {",
      "  packageNames: [],",
      "  registrations: [{",
      '    manifest: { name: "demo", displayName: "Demo", description: "Demo" },',
      `    hooks: { systemPrompt(ctx) { ${hookBody} } },`,
      "  }],",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  return file;
}

/**
 * Render the virtual modules that `juniorNitro` injects at build. By default
 * the build's env has the runtime's bot name.
 */
async function renderBuild(
  tempRoot: string,
  options: JuniorNitroOptions = {},
  env: Env = { JUNIOR_BOT_NAME: testApp().config.bot.name },
): Promise<{ config: string; systemPrompts: string }> {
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
    { plugins: "./plugins", ...options },
    env,
  );
  const render = async (id: string) => {
    const template = virtual[id];
    if (template === undefined) {
      throw new Error(`juniorNitro did not inject ${id}`);
    }
    return typeof template === "function" ? template() : template;
  };
  const systemPrompts = await render("#junior/system-prompts");
  return { config: await render("#junior/config"), systemPrompts };
}

/** Render `#junior/system-prompts` as `juniorNitro` does at build. */
async function renderSystemPrompts(tempRoot: string): Promise<string> {
  return (await renderBuild(tempRoot)).systemPrompts;
}

/** Import a rendered `#junior/system-prompts` module. */
async function importBuiltSystemPrompts(
  code: string,
): Promise<BuiltSystemPrompts> {
  return await import(`data:text/javascript,${encodeURIComponent(code)}`);
}

/** Import the table of a rendered `#junior/system-prompts` module. */
async function importSystemPrompts(code: string): Promise<SystemPromptTable> {
  return (await importBuiltSystemPrompts(code)).systemPrompts;
}

afterEach(async () => {
  for (const tempDir of tempDirs.splice(0)) {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

describe("juniorNitro system prompts", () => {
  it("renders the same system prompts at build as the runtime builds", async () => {
    const tempRoot = await makeTempDir();
    const file = await writeSystemPromptPlugin(
      tempRoot,
      "return [{ text: `Demo guidance for ${ctx.platform}` }];",
    );
    const systemPrompts = await importSystemPrompts(
      await renderSystemPrompts(tempRoot),
    );
    const pluginModule: {
      plugins: { registrations: PluginRegistration[] };
    } = await import(pathToFileURL(file).href);

    for (const platform of ["slack", "local"] as const) {
      const guidance = buildPluginSystemPromptContributions(
        await getPluginSystemPromptContributions(
          pluginModule.plugins.registrations,
          platform,
        ),
      );
      for (const mode of PROMPT_MODES) {
        const sections = systemPrompts[platform][mode];
        // The runtime here has no app plugins, so it builds only the core
        // blocks.
        expect(
          sections
            .slice(0, -1)
            .map((section) => section.text)
            .join("\n\n"),
        ).toBe(
          await buildDeploymentSystemPrompt(
            testApp(),
            platform,
            mode,
            testApp().config.bot,
          ),
        );
        expect(sections.at(-1)).toEqual({ name: "plugins", text: guidance });
      }
    }
  });

  it("builds the system prompts and the runtime bot names from juniorNitro({ botName, botSlackName })", async () => {
    const tempRoot = await makeTempDir();
    await writeSystemPromptPlugin(tempRoot, "return [];");
    const named = await renderBuild(
      tempRoot,
      { botName: "Junior", botSlackName: "jr" },
      { JUNIOR_BOT_NAME: "junior" },
    );
    const unnamed = await importSystemPrompts(
      await renderSystemPrompts(tempRoot),
    );
    const table = await importSystemPrompts(named.systemPrompts);
    const identity = (sections: { name: string; text: string }[]) =>
      sections.find((section) => section.name === "identity");

    expect(named.config).toContain('export const botName = "Junior";');
    expect(named.config).toContain('export const botSlackName = "jr";');
    expect(identity(table.slack.conversation)?.text).toContain(
      "Your name is `Junior`. Your Slack username is `jr`.",
    );
    expect(identity(table.local.conversation)?.text).toContain(
      "Your assistant name is `Junior`.",
    );
    const configured = useConfig(testApp(), {
      bot: { name: "Junior", slackUserName: "jr" },
    });
    for (const platform of ["slack", "local"] as const) {
      const sections = table[platform].conversation;
      // The runtime builds the same prompt with the same bot names.
      expect(sections.map((section) => section.text).join("\n\n")).toBe(
        await buildDeploymentSystemPrompt(
          configured,
          platform,
          "conversation",
          configured.config.bot,
        ),
      );
      expect(identity(sections)).not.toEqual(
        identity(unnamed[platform].conversation),
      );
    }
  });

  it("fails the build when a systemPrompt hook throws", async () => {
    const tempRoot = await makeTempDir();
    await writeSystemPromptPlugin(tempRoot, 'throw new Error("no guidance");');

    await expect(renderSystemPrompts(tempRoot)).rejects.toThrow(
      'Plugin "demo" systemPrompt hook failed',
    );
  });

  it("fails the build when SOUL.md exists but can't be read", async () => {
    const tempRoot = await fs.realpath(await makeTempDir());
    await writeSystemPromptPlugin(tempRoot, "return [];");
    const soulPath = path.join(tempRoot, "app", "SOUL.md");
    // A directory where the file should be gives a read error other than
    // "not found", as a file that the build user can't read does.
    await fs.mkdir(soulPath, { recursive: true });
    await expect(renderSystemPrompts(tempRoot)).rejects.toThrow(
      `SOUL.md at ${soulPath} can't be read`,
    );
  });

  it("fails the build when SOUL.md is empty", async () => {
    const tempRoot = await fs.realpath(await makeTempDir());
    await writeSystemPromptPlugin(tempRoot, "return [];");
    await fs.mkdir(path.join(tempRoot, "app"));
    const soulPath = path.join(tempRoot, "app", "SOUL.md");
    await fs.writeFile(soulPath, " \n\t\n");
    await expect(renderSystemPrompts(tempRoot)).rejects.toThrow(
      `SOUL.md at ${soulPath} is empty`,
    );
  });

  it("builds the default personality when SOUL.md is missing", async () => {
    const tempRoot = await fs.realpath(await makeTempDir());
    await writeSystemPromptPlugin(tempRoot, "return [];");
    await fs.mkdir(path.join(tempRoot, "app"));
    await fs.writeFile(path.join(tempRoot, "app", "WORLD.md"), "World\n");
    const app = createTestAppContext({
      paths: { home: path.join(tempRoot, "app") },
    });
    const built = await importBuiltSystemPrompts(
      await renderSystemPrompts(tempRoot),
    );
    const sections = built.systemPrompts.local.conversation;
    expect(sections.map((section) => section.name)).toContain("world");
    expect(built.personality).toBe(readDeploymentPersonality(app));
    // With no SOUL.md, the runtime also uses the default personality.
    expect(sections.map((section) => section.text).join("\n\n")).toBe(
      await buildDeploymentSystemPrompt(
        app,
        "local",
        "conversation",
        app.config.bot,
      ),
    );
  });

  it("fails the build when WORLD.md exists but can't be read", async () => {
    const tempRoot = await fs.realpath(await makeTempDir());
    await writeSystemPromptPlugin(tempRoot, "return [];");
    const worldPath = path.join(tempRoot, "app", "WORLD.md");
    // A directory where the file should be gives a read error other than
    // "not found", as a file that the build user can't read does.
    await fs.mkdir(worldPath, { recursive: true });
    await expect(renderSystemPrompts(tempRoot)).rejects.toThrow(
      `WORLD.md at ${worldPath} can't be read`,
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", " \n\t\n"],
  ])("builds no World section when WORLD.md is %s", async (_case, world) => {
    const tempRoot = await fs.realpath(await makeTempDir());
    await writeSystemPromptPlugin(tempRoot, "return [];");
    await fs.mkdir(path.join(tempRoot, "app"));
    if (world !== undefined) {
      await fs.writeFile(path.join(tempRoot, "app", "WORLD.md"), world);
    }
    const app = createTestAppContext({
      paths: { home: path.join(tempRoot, "app") },
    });
    const built = await importSystemPrompts(
      await renderSystemPrompts(tempRoot),
    );
    const sections = built.local.conversation;
    expect(sections.map((section) => section.name)).not.toContain("world");
    // The runtime also builds no World section.
    const runtimePrompt = await buildDeploymentSystemPrompt(
      app,
      "local",
      "conversation",
      app.config.bot,
    );
    expect(runtimePrompt).not.toContain("# World");
    expect(sections.map((section) => section.text).join("\n\n")).toBe(
      runtimePrompt,
    );
  });

  it("reads each Turn's system prompt from the build's table", async () => {
    const tempRoot = await makeTempDir();
    await writeSystemPromptPlugin(
      tempRoot,
      'return [{ text: "Built guidance" }];',
    );
    const built = await importBuiltSystemPrompts(
      await renderSystemPrompts(tempRoot),
    );
    const app = createTestAppContext({
      builtSystemPrompts: built,
      plugins: [runtimeSystemPromptPlugin],
    });

    const prompt = await buildDeploymentSystemPrompt(
      app,
      "slack",
      "conversation",
      app.config.bot,
    );

    expect(prompt).toBe(
      built.systemPrompts.slack.conversation
        .map((section) => section.text)
        .join("\n\n"),
    );
    expect(prompt).toContain("Built guidance");
    expect(prompt).not.toContain("Runtime guidance");
  });

  it("builds each Turn's system prompt from the registered plugins with no build", async () => {
    const app = createTestAppContext({ plugins: [runtimeSystemPromptPlugin] });

    await expect(
      buildDeploymentSystemPrompt(app, "slack", "conversation", app.config.bot),
    ).resolves.toContain("Runtime guidance");
  });

  it("runs each systemPrompt hook once per platform with no db, cache or mode", async () => {
    const tempRoot = await makeTempDir();
    await writeSystemPromptPlugin(
      tempRoot,
      [
        "(globalThis.__juniorSystemPromptCalls ??= []).push({",
        "  keys: Object.keys(ctx).sort(),",
        "  platform: ctx.platform,",
        "});",
        "return [];",
      ].join(" "),
    );
    const globalState = globalThis as typeof globalThis & {
      __juniorSystemPromptCalls?: unknown[];
    };
    delete globalState.__juniorSystemPromptCalls;

    try {
      await renderSystemPrompts(tempRoot);
      expect(globalState.__juniorSystemPromptCalls).toEqual(
        expect.arrayContaining([
          { keys: ["log", "platform", "plugin"], platform: "slack" },
          { keys: ["log", "platform", "plugin"], platform: "local" },
        ]),
      );
      expect(globalState.__juniorSystemPromptCalls).toHaveLength(2);
    } finally {
      delete globalState.__juniorSystemPromptCalls;
    }
  });
});
