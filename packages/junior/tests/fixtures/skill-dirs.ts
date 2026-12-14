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
  /** Catalog tool names for `metadata.tools`. */
  tools?: string[];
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
 * ones, and whose home holds `referenceFiles`, by file name. The
 * directories are removed when the test ends.
 */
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
