import { recordSkillLoaded } from "@/threads/projection";
import { logWarn } from "@/chat/logging";
import { discoverSkills, logSkillDiscovery } from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { loadSkillResult, renderInvokedSkill } from "@/chat/skill-load";
import { incrementStat } from "@/stats";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";

let startupDiscoveryLogged = false;

export function loadableSkills(
  availableSkills: SkillMetadata[],
  invokedSkillNames: readonly string[],
): SkillMetadata[] {
  const byName = new Map(availableSkills.map((skill) => [skill.name, skill]));
  const unlocked = new Set<string>();
  const pending = [
    ...invokedSkillNames,
    ...availableSkills
      .filter((skill) => skill.disableModelInvocation !== true)
      .map((skill) => skill.name),
  ];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const skill = byName.get(name);
    if (!skill || unlocked.has(name)) {
      continue;
    }
    unlocked.add(name);
    pending.push(...(skill.references ?? []));
  }
  return availableSkills.filter((skill) => unlocked.has(skill.name));
}

export async function recordLoadedSkill(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  threadId: string,
  skill: SkillMetadata,
): Promise<void> {
  if (skill.disableModelInvocation) {
    await recordSkillLoaded(app, {
      threadId,
      skillName: skill.name,
    });
  }
  try {
    await incrementStat(app, {
      namespace: skill.pluginProvider ?? "junior",
      metric: "skill_load",
      name: skill.name,
    });
  } catch (error) {
    logWarn("skill.load.stat.failed", {
      "app.skill.name": skill.name,
      "app.plugin.name": skill.pluginProvider,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

export async function discoverRunSkills(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
  args: {
    skillDirs?: string[] | undefined;
  },
): Promise<SkillMetadata[]> {
  const availableSkills = await discoverSkills(app, {
    additionalRoots: args.skillDirs,
  });
  if (!startupDiscoveryLogged) {
    startupDiscoveryLogged = true;
    logSkillDiscovery(app, availableSkills);
  }
  return availableSkills;
}

export async function loadInvokedSkills(
  app: Pick<BaseContext, "sql"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog">,
  args: {
    availableSkills: SkillMetadata[];
    threadId: string;
    invokedSkillNames: readonly string[];
    resumed: boolean;
    skillSandbox: SkillSandbox;
  },
): Promise<string[]> {
  const parts: string[] = [];
  /* oxlint-disable no-await-in-loop -- Skills load in invocation order, so the last one stays active. */
  for (const name of args.invokedSkillNames) {
    const { result, skill } = await loadSkillResult(
      app,
      args.availableSkills,
      name,
    );
    const active = await args.skillSandbox.loadSkill(app, name);
    if (!args.resumed) {
      await recordLoadedSkill(app, args.threadId, active ?? skill);
    }
    parts.push(renderInvokedSkill(result));
  }
  /* oxlint-enable no-await-in-loop */
  return parts;
}
