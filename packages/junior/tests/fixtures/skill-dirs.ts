import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { installAppContext, type AppContext } from "@/app/context";

type TestSkill = {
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
 * Install skills in a temporary skill root, set as the only configured skill
 * dir of the installed context. Returns that context, and a function that
 * restores the previous context and removes the root. A context that the
 * test installed after this one, such as with createApp, stays installed, so
 * its owner still finds and closes it.
 */
export async function installTestSkills(
  app: AppContext,
  skills: TestSkill[],
): Promise<{ app: AppContext; remove: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "junior-test-skills-"));
  for (const skill of skills) {
    await writeTestSkill(root, skill);
  }
  const previous = app;
  const configured: AppContext = {
    ...previous,
    config: { ...previous.config, skills: { dirs: [root] } },
    // The previous context owns the services and closes them.
    close: async () => {},
  };
  installAppContext(configured);
  return {
    app: configured,
    remove: async () => {
      const installed = installAppContext(undefined);
      installAppContext(installed === configured ? previous : installed);
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
