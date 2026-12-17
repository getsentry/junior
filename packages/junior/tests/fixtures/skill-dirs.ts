import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import type { AppContext } from "@/app/context";
import type { JuniorAppPaths } from "@/app/context-types";
import { resolveAppContentPaths } from "@/chat/discovery";

export type TestSkill = {
  name: string;
  description: string;
  body: string;
  disableModelInvocation?: boolean;
  tools?: string[];
};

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
      ...(skill.tools
        ? ["metadata:", `  tools: ${skill.tools.join(" ")}`]
        : []),
      "---",
      "",
      skill.body,
      "",
    ].join("\n"),
  );
}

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
      close: async () => {},
    },
    remove: async () => {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

export async function testAppPaths({
  skills = [],
  referenceFiles = {},
}: {
  skills?: TestSkill[] | undefined;
  referenceFiles?: Record<string, string> | undefined;
}): Promise<JuniorAppPaths> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "junior-test-skills-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  for (const skill of skills) await writeTestSkill(root, skill);
  const paths = {
    ...resolveAppContentPaths(process.cwd()),
    skillRoots: [root],
  };
  const files = Object.entries(referenceFiles);
  if (files.length === 0) return paths;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "junior-test-home-"));
  onTestFinished(() => fs.rm(home, { recursive: true, force: true }));
  for (const [name, text] of files) {
    await fs.writeFile(path.join(home, name), text);
  }
  return { ...paths, home };
}
