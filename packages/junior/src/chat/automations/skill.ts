/**
 * Skills that an Automation can run. Any discovered skill can run, also a
 * skill with `disable-model-invocation`, because the Automation names it.
 */
import { discoverSkills, type SkillMetadata } from "@/chat/skills";
import type { AppContext } from "@/app/context-types";

/** Find an installed skill by name. */
export async function findAutomationSkill(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
  name: string,
): Promise<SkillMetadata | undefined> {
  return (await discoverSkills(app)).find((skill) => skill.name === name);
}

/** Say why an Automation whose skill is gone cannot run. */
export function missingAutomationSkillReason(name: string): string {
  return `The skill ${name} is no longer installed. Choose another skill or switch to an instruction.`;
}
