import {
  escapeClosingTag,
  renderTag,
  startsWithTag,
} from "@sentry/junior-plugin-api";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  sandboxSkillDir,
  sandboxSkillFile,
  sandboxSkillPathResolution,
} from "@/chat/sandbox/paths";
import { loadSkillsByName } from "@/chat/skills";
import type { Skill, SkillMetadata } from "@/chat/skill-types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const INVOKED_SKILL_TAG = "invoked-skill";

export type LoadSkillResult = {
  skill_name: string;
  description: string;
  skill_dir: string;
  working_directory: string;
  location: string;
  path_resolution: string;
  instructions: string;
  loadable_skills?: string[];
};

export function skillLoadResult(
  skill: Pick<Skill, "name" | "description" | "body">,
  loadableSkills: string[] = [],
): LoadSkillResult {
  const skillDir = sandboxSkillDir(skill.name);
  return {
    skill_name: skill.name,
    description: skill.description,
    skill_dir: skillDir,
    working_directory: skillDir,
    location: sandboxSkillFile(skill.name),
    path_resolution: sandboxSkillPathResolution(skill.name),
    instructions: skill.body,
    ...(loadableSkills.length > 0
      ? { loadable_skills: loadableSkills }
      : undefined),
  };
}

export async function loadSkillResult(
  app: Pick<PluginsContext, "catalog">,
  availableSkills: SkillMetadata[],
  skillName: string,
): Promise<{ result: LoadSkillResult; skill: Skill }> {
  const requested = skillName.trim().toLowerCase();
  const skill = availableSkills.find(
    (entry) => entry.name.toLowerCase() === requested,
  );
  if (!skill) {
    throw new ToolInputError(
      `Unknown skill: ${skillName}. Available skills: ${availableSkills
        .map((entry) => entry.name)
        .join(", ")}`,
    );
  }
  const [loaded] = await loadSkillsByName(app, [skill.name], availableSkills);
  if (!loaded) {
    throw new Error(`failed to load ${skill.name}`);
  }
  const loadable = (skill.references ?? []).filter(
    (name) =>
      name !== skill.name &&
      availableSkills.some(
        (entry) => entry.name === name && entry.disableModelInvocation,
      ),
  );
  return {
    result: skillLoadResult({ ...skill, body: loaded.body }, loadable),
    skill: { ...skill, body: loaded.body },
  };
}

export function renderInvokedSkill(result: LoadSkillResult): string {
  return renderTag(INVOKED_SKILL_TAG, { name: result.skill_name }, [
    `description: ${result.description}`,
    `skill_dir: ${result.skill_dir}`,
    `working_directory: ${result.working_directory}`,
    `location: ${result.location}`,
    `path_resolution: ${result.path_resolution}`,
    ...(result.loadable_skills
      ? [`loadable_skills: ${result.loadable_skills.join(", ")}`]
      : []),
    "",
    escapeClosingTag(result.instructions, INVOKED_SKILL_TAG),
  ]);
}

export function isInvokedSkillText(text: string): boolean {
  return startsWithTag(text, [INVOKED_SKILL_TAG]);
}
