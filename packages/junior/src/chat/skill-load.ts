// What loading one skill gives the model: the `loadSkill` result, and the
// `<invoked-skill>` block that gives the same result for a skill that the
// request invoked, so the model does not spend a step calling `loadSkill`.
import {
  escapeClosingTag,
  renderTag,
  startsWithTag,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  sandboxSkillDir,
  sandboxSkillFile,
  sandboxSkillPathResolution,
} from "@/chat/sandbox/paths";
import {
  loadSkillsByName,
  type Skill,
  type SkillMetadata,
} from "@/chat/skills";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const INVOKED_SKILL_TAG = "invoked-skill";

/** The fields that `loadSkill` returns for one skill. */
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

/**
 * Loads one skill by name from `availableSkills`, and returns its `loadSkill`
 * result and the loaded skill. An unknown name is a fixable input error.
 */
export async function loadSkillResult(
  app: Pick<AppContext, "catalog">,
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
  // `availableSkills` holds the manual-only skills that this skill
  // references, but `<available-skills>` leaves them out, so name them here.
  const loadable = (skill.references ?? []).filter(
    (name) =>
      name !== skill.name &&
      availableSkills.some(
        (entry) => entry.name === name && entry.disableModelInvocation,
      ),
  );
  const skillDir = sandboxSkillDir(skill.name);
  return {
    result: {
      skill_name: skill.name,
      description: skill.description,
      skill_dir: skillDir,
      working_directory: skillDir,
      location: sandboxSkillFile(skill.name),
      path_resolution: sandboxSkillPathResolution(skill.name),
      instructions: loaded.body,
      ...(loadable.length > 0 ? { loadable_skills: loadable } : undefined),
    },
    // Discovery's metadata has the skill's invocation policy and tool limits.
    skill: { ...skill, body: loaded.body },
  };
}

/**
 * Renders the `<invoked-skill>` part of a skill that the request invoked:
 * the `loadSkill` result as `key: value` lines, then the raw instructions. It
 * is not a runtime input tag in `input-tags.ts`, so readers of what the
 * person asked leave the skill text out.
 */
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

/**
 * Whether a prompt text part is an `<invoked-skill>` block. Guardian's
 * evidence shows it as the `loadSkill` result that it holds.
 */
export function isInvokedSkillText(text: string): boolean {
  return startsWithTag(text, [INVOKED_SKILL_TAG]);
}
