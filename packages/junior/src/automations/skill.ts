import { discoverSkills } from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";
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
