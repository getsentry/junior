import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSkills } from "@/chat/skills";
import { createTestAppContext } from "../fixtures/app-context";

async function writeSkill(
  rootDir: string,
  directoryName: string,
  skillName: string,
): Promise<void> {
  const skillDir = path.join(rootDir, directoryName);
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, "SKILL.md"),
    [
      "---",
      `name: ${skillName}`,
      `description: ${skillName} skill`,
      "---",
      "",
      "# Body",
    ].join("\n"),
    "utf8",
  );
}

describe("discoverSkills plugin ownership", () => {
  it("attaches pluginProvider only to plugin-owned skills", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-skill-plugin-provider-"),
    );
    const pluginsRoot = path.join(tempRoot, "plugins");
    const pluginRoot = path.join(pluginsRoot, "demo");
    const localSkillsRoot = path.join(tempRoot, "skills");

    await fs.mkdir(path.join(pluginRoot, "skills"), { recursive: true });
    await fs.writeFile(
      path.join(pluginRoot, "plugin.yaml"),
      ["name: demo", "display-name: Demo", "description: Demo plugin"].join(
        "\n",
      ),
      "utf8",
    );
    await writeSkill(path.join(pluginRoot, "skills"), "triage", "triage");
    await writeSkill(localSkillsRoot, "notes", "notes");

    try {
      const app = createTestAppContext({
        paths: {
          cwd: tempRoot,
          skillRoots: [localSkillsRoot],
          pluginRoots: [pluginsRoot],
        },
      });

      const skills = await discoverSkills(app);
      expect(skills.find((skill) => skill.name === "triage")).toMatchObject({
        name: "triage",
        pluginProvider: "demo",
      });
      expect(skills.find((skill) => skill.name === "notes")).toMatchObject({
        name: "notes",
      });
      expect(
        skills.find((skill) => skill.name === "notes")?.pluginProvider,
      ).toBeUndefined();
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
