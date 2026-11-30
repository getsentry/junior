import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshAppContext } from "../../fixtures/app-context";

const originalCwd = process.cwd();

async function writeSkill(pluginDir: string, name: string) {
  const skillDir = path.join(pluginDir, "skills", name);
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, "SKILL.md"),
    [
      "---",
      `name: ${name}`,
      "description: Use provider data.",
      "---",
      "",
      "Use the provider CLI.",
    ].join("\n"),
    "utf8",
  );
  return skillDir;
}

// Setup loads the app modules for its context, so reset them before the
// `vi.doMock` calls of a test.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  process.chdir(originalCwd);
  vi.doUnmock("@/chat/discovery");
  vi.doUnmock("@/chat/plugins/package-discovery");
});

describe("loadSkill tool", () => {
  it("does not advertise MCP for non-MCP plugin skills", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-load-skill-"),
    );
    process.chdir(tempRoot);

    const pluginDir = path.join(tempRoot, "sentry-plugin");
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, "plugin.yaml"),
      [
        "name: sentry",
        "display-name: Sentry",
        "description: Sentry issue tracking",
      ].join("\n"),
      "utf8",
    );
    await writeSkill(pluginDir, "sentry");

    vi.doMock("@/chat/discovery", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/chat/discovery")>()),
      pluginRoots: () => [pluginDir],
      skillRoots: () => [],
    }));
    vi.doMock("@/chat/plugins/package-discovery", () => ({
      discoverInstalledPluginPackageContent: () => ({
        packageNames: [],
        packages: [],
        manifestRoots: [],
        skillRoots: [],
        tracingIncludes: [],
      }),
    }));

    const app = await installFreshAppContext();
    const { discoverSkills } = await import("@/chat/skills");
    const { createLoadSkillTool } =
      await import("@/chat/tools/skill/load-skill");

    const skills = await discoverSkills(app);
    expect(skills).toEqual([
      expect.objectContaining({
        name: "sentry",
        pluginProvider: "sentry",
      }),
    ]);

    const result = await createLoadSkillTool(app, skills).execute!(
      { skill_name: "sentry" },
      {},
    );

    expect(result).toMatchObject({
      skill_name: "sentry",
    });
    expect(result).not.toHaveProperty("mcp_provider");
    expect(result).not.toHaveProperty("available_tool_count");
  });
});
