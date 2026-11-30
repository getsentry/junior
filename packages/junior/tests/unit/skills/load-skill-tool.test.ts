import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSkills } from "@/chat/skills";
import { sandboxSkillDir, sandboxSkillFile } from "@/chat/sandbox/paths";
import { createLoadSkillTool } from "@/chat/tools/skill/load-skill";
import type { Skill, SkillMetadata } from "@/chat/skills";
import { useAppContext } from "../../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

describe("load_skill tool", () => {
  it("loads a skill from host storage and returns instructions", async () => {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-load-skill-"),
    );
    await fs.writeFile(
      path.join(skillRoot, "SKILL.md"),
      [
        "---",
        "name: test-skill",
        "description: A test skill with metadata",
        "---",
        "",
        "Instruction body",
      ].join("\n"),
      "utf8",
    );

    const firstSkill: SkillMetadata = {
      name: "test-skill",
      description: "A test skill with metadata",
      skillPath: skillRoot,
      allowedTools: ["bash"],
    };
    const availableSkills = [firstSkill];
    const loaded: Skill[] = [];
    const tool = createLoadSkillTool(getAppContext(), availableSkills, {
      onSkillLoaded: (skill) => {
        loaded.push(skill);
      },
    });
    if (typeof tool.execute !== "function") {
      throw new Error("load_skill execute function missing");
    }

    const result = await tool.execute({ skill_name: firstSkill.name }, {
      toolCallId: "tool-call-1",
      messages: [],
    } as any);

    expect(result).toMatchObject({
      skill_name: firstSkill.name,
    });
    expect((result as any).location).toBe(sandboxSkillFile(firstSkill.name));
    expect((result as any).skill_dir).toBe(sandboxSkillDir(firstSkill.name));
    expect((result as any).working_directory).toBe(
      sandboxSkillDir(firstSkill.name),
    );
    expect((result as any).path_resolution).toContain(
      sandboxSkillDir(firstSkill.name),
    );
    expect((result as any).instructions).toBe("Instruction body");
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      name: firstSkill.name,
      skillPath: firstSkill.skillPath,
      body: "Instruction body",
    });
    expect(loaded[0]).toMatchObject({
      ...(firstSkill.pluginProvider
        ? { pluginProvider: firstSkill.pluginProvider }
        : undefined),
      ...(firstSkill.allowedTools
        ? { allowedTools: firstSkill.allowedTools }
        : undefined),
    });
  });

  it("names the manual-only skills that the loaded skill makes loadable", async () => {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-load-skill-"),
    );
    await fs.writeFile(
      path.join(skillRoot, "SKILL.md"),
      [
        "---",
        "name: launch-review",
        "description: Review a launch",
        "---",
        "",
        "Run $launch-checks, then $brief.",
      ].join("\n"),
      "utf8",
    );
    const review: SkillMetadata = {
      name: "launch-review",
      description: "Review a launch",
      skillPath: skillRoot,
      references: ["launch-checks", "brief"],
    };
    const checks: SkillMetadata = {
      name: "launch-checks",
      description: "Run launch checks",
      skillPath: "/tmp/launch-checks",
      disableModelInvocation: true,
    };
    const brief: SkillMetadata = {
      name: "brief",
      description: "Brief",
      skillPath: "/tmp/brief",
    };
    const tool = createLoadSkillTool(getAppContext(), [review, checks, brief]);

    const result = await tool.execute!({ skill_name: "launch-review" }, {
      toolCallId: "tool-call-3",
      messages: [],
    } as any);

    expect(result).toMatchObject({ loadable_skills: ["launch-checks"] });
  });

  it("rejects an unknown skill name", async () => {
    const availableSkills = await discoverSkills(getAppContext());
    const tool = createLoadSkillTool(getAppContext(), availableSkills);
    if (typeof tool.execute !== "function") {
      throw new Error("load_skill execute function missing");
    }

    await expect(
      tool.execute({ skill_name: "does-not-exist" }, {
        toolCallId: "tool-call-2",
        messages: [],
      } as any),
    ).rejects.toThrow("Unknown skill: does-not-exist");
  });
});
