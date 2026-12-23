import { discoverSkills, type SkillMetadata } from "@/chat/skills";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";

export async function findAutomationSkill(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
  name: string,
): Promise<SkillMetadata | undefined> {
  return (await discoverSkills(app)).find((skill) => skill.name === name);
}

export function missingAutomationSkillReason(name: string): string {
  return `The skill ${name} is no longer installed. Choose another skill or switch to an instruction.`;
}
