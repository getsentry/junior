import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import type { AppContext } from "@/app/context";
import type { JuniorAppPaths } from "@/app/context-types";
import { resolveAppContentPaths } from "@/chat/discovery";

/** One skill that a test writes into a skill root. */
export type TestSkill = {
  name: string;
  description: string;
  body: string;
  disableModelInvocation?: boolean;
};

/** Write one skill into a skill root, as a deploy that adds it does. */
export async function writeTestSkill(
  root: string,
  skill: TestSkill,
): Promise<void> {
  const dir = path.join(root, skill.name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    [
      "---",
      `name: ${skill.name}`,
      `description: ${skill.description}`,
      ...(skill.disableModelInvocation
        ? ["disable-model-invocation: true"]
        : []),
      "---",
      "",
      skill.body,
      "",
    ].join("\n"),
  );
}

/**
 * Write skills in a temporary skill root. Returns a copy of `app` with that
 * root as its only skill dir, and a function that removes the root.
 */
export async function installTestSkills(
  app: AppContext,
  skills: TestSkill[],
): Promise<{ app: AppContext; remove: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "junior-test-skills-"));
  for (const skill of skills) {
    await writeTestSkill(root, skill);
  }
  return {
    app: {
      ...app,
      config: { ...app.config, skills: { dirs: [root] } },
      // The context that this one copies owns its services and closes them.
      close: async () => {},
    },
    remove: async () => {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

/**
 * App paths whose only skill directory holds `skills`, besides the built-in
 * ones. The directory is removed when the test ends.
 */
export async function testSkillPaths(
  skills: TestSkill[],
): Promise<JuniorAppPaths> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "junior-test-skills-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  for (const skill of skills) await writeTestSkill(root, skill);
  return { ...resolveAppContentPaths(process.cwd()), skillRoots: [root] };
}
