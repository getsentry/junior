import path from "node:path";
import type { ToolResultNudge } from "@/chat/plugins/after-tool-hooks";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import type { SkillMetadata } from "@/chat/skills";

const FILE_TOOLS: ReadonlySet<string> = new Set(["editFile", "writeFile"]);

// Every checkout, Workspace or ad hoc, is at `repos/<name>` under the sandbox
// root, and `paths` patterns are relative to the checkout.
const CHECKOUT_FILE_RE = /^repos\/[^/]+\/(.+)$/;

/**
 * Return the path that `paths` patterns match for a sandbox file: relative
 * to its checkout, else to the sandbox root. Undefined outside the root.
 */
export function skillPathsTarget(filePath: string): string | undefined {
  const relative = path.posix.relative(
    SANDBOX_WORKSPACE_ROOT,
    // The file tools trim `path` before they write.
    path.posix.resolve(SANDBOX_WORKSPACE_ROOT, filePath.trim()),
  );
  if (!relative || relative.startsWith("..")) return undefined;
  return CHECKOUT_FILE_RE.exec(relative)?.[1] ?? relative;
}

/** Return the model-invocable skills whose `paths` match a target path. */
export function skillsMatchingPath(
  skills: SkillMetadata[],
  target: string,
): SkillMetadata[] {
  return skills.filter(
    (skill) =>
      !skill.disableModelInvocation &&
      skill.paths?.some((pattern) => path.posix.matchesGlob(target, pattern)),
  );
}

/**
 * Point the agent at skills that it has not loaded and whose `paths` match
 * the file that an `editFile` or `writeFile` call changed. This lives in core,
 * not in an `afterToolExecute` hook, because it needs the Turn's loaded
 * skills, which plugin hooks cannot read.
 */
export function skillPathsNudge(
  skills: SkillSandbox,
  toolName: string,
  input: Record<string, unknown>,
): ToolResultNudge | undefined {
  if (!FILE_TOOLS.has(toolName)) return undefined;
  const filePath = input["path"];
  if (typeof filePath !== "string") return undefined;
  const target = skillPathsTarget(filePath);
  if (!target) return undefined;
  const loaded = new Set(skills.getLoadedSkillNames());
  const matched = skillsMatchingPath(
    skills.getAvailableSkills().filter((skill) => !loaded.has(skill.name)),
    target,
  );
  if (matched.length === 0) return undefined;
  const names = matched.map((skill) => `\`${skill.name}\``).join(", ");
  const [noun, pronoun] =
    matched.length === 1 ? ["skill", "it"] : ["skills", "them"];
  return {
    pluginName: "skills",
    message: `\`${target}\` matches the \`paths\` of ${noun} ${names}. Load ${pronoun} with \`loadSkill\` and follow ${pronoun} for this change.`,
  };
}
