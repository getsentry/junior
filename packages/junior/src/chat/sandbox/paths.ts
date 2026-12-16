export const SANDBOX_WORKSPACE_ROOT = "/vercel/sandbox";
export const SANDBOX_REPOS_ROOT = `${SANDBOX_WORKSPACE_ROOT}/repos`;
export const SANDBOX_SKILLS_ROOT = `${SANDBOX_WORKSPACE_ROOT}/skills`;
export const SANDBOX_DATA_ROOT = `${SANDBOX_WORKSPACE_ROOT}/data`;
export const SANDBOX_JUNIOR_ROOT = `${SANDBOX_WORKSPACE_ROOT}/.junior`;
export const SANDBOX_SCRATCH_ROOT = "/tmp/jr";
export const SANDBOX_CGROUP_ROOT = "/sys/fs/cgroup";
export const SANDBOX_AGENT_CGROUP = `${SANDBOX_CGROUP_ROOT}/agent`;
export const ATTACHMENT_DIR = ".junior/attachments";
const SANDBOX_RUNTIME_BIN_DIR = `${SANDBOX_JUNIOR_ROOT}/bin`;

export const SANDBOX_COMMAND_PATH = `$PATH:${SANDBOX_RUNTIME_BIN_DIR}`;

export function sandboxSkillDir(skillName: string): string {
  return `${SANDBOX_SKILLS_ROOT}/${skillName}`;
}

export function sandboxSkillFile(skillName: string): string {
  return `${sandboxSkillDir(skillName)}/SKILL.md`;
}

export function sandboxSkillPathResolution(skillName: string): string {
  const skillDir = sandboxSkillDir(skillName);
  return `Resolve relative paths in this skill against ${skillDir}. For bash commands from this skill, cd to ${skillDir} first or use absolute paths.`;
}
