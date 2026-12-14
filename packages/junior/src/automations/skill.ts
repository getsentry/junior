import { discoverSkills, type SkillMetadata } from "@/chat/skills";
import type { AppContext } from "@/app/context-types";

export async function findAutomationSkill(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
  name: string,
): Promise<SkillMetadata | undefined> {
  return (await discoverSkills(app)).find((skill) => skill.name === name);
}

export function missingAutomationSkillReason(name: string): string {
  return `The skill ${name} is no longer installed. Choose another skill or switch to an instruction.`;
}
