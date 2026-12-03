import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSkills } from "@/chat/skills";
import { createLoadSkillTool } from "@/chat/tools/skill/load-skill";
import { createTestAppContext } from "../../fixtures/app-context";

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

describe("loadSkill tool", () => {
  it("does not advertise MCP for non-MCP plugin skills", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-load-skill-"),
    );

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

    const app = createTestAppContext({
      paths: { cwd: tempRoot, skillRoots: [], pluginRoots: [pluginDir] },
    });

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
