/** Run-scoped skill discovery and explicit invocation. */
import type { AgentRun } from "@/chat/agent/types";
import type { Actor } from "@sentry/junior-plugin-api";
import { dispatchInstructionsInvokeSkills } from "@/conversations/kind-behavior";
import { recordSkillLoaded } from "@/conversations/projection";
import { logWarn } from "@/chat/logging";
import { instructionProvenanceFor } from "@/conversations/provenance";
import {
  discoverSkills,
  logSkillDiscovery,
  type SkillMetadata,
} from "@/chat/skills";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { loadSkillResult, renderInvokedSkill } from "@/chat/skill-load";
import type { PiMessage } from "@/core/model/pi-messages";
import { readTaskInstructions } from "@/chat/task-input";
import { incrementStat } from "@/stats";
import type { AppContext } from "@/app/context-types";

let startupDiscoveryLogged = false;

/**
 * Return the skills that the model can load with `loadSkill`. A manual-only
 * skill is loadable only when the Turn's message invokes it, when `loadSkill`
 * loaded it earlier in the Conversation, or when a loadable skill references
 * it as `$name` in its SKILL.md instructions. The model can load any loadable
 * skill at any time, so the list is fixed for the Turn. No other text, such
 * as memory, thread messages, or tool results, unlocks one.
 */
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

/**
 * Record a skill that `loadSkill` loaded: a manual-only one stays loadable
 * for the rest of the Conversation, and the load counts in the skill stats.
 * A failed stat does not fail the load.
 */
export async function recordLoadedSkill(
  app: Pick<AppContext, "sql" | "stores">,
  conversationId: string,
  skill: SkillMetadata,
): Promise<void> {
  if (skill.disableModelInvocation) {
    await recordSkillLoaded(app, {
      conversationId,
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

/** Discover skills for one slice; emits the startup discovery summary once per process. */
export async function discoverRunSkills(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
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

/**
 * Return the text whose skill references unlock skills in this Run: the
 * person's own input, or the instructions of an Automation run. Text that no
 * person wrote for this Run, such as Event text, an agent result, a parent
 * agent task, or a plugin dispatch, unlocks nothing.
 */
export function skillInvocationText(
  run: Pick<AgentRun, "dispatch" | "instruction">,
  actor: Actor | undefined,
): string {
  if (run.dispatch) {
    return dispatchInstructionsInvokeSkills(run.dispatch)
      ? (readTaskInstructions(run.instruction.text) ?? "")
      : "";
  }
  const provenance =
    run.instruction.provenance ?? instructionProvenanceFor(actor);
  if (
    provenance.authority !== "instruction" ||
    !provenance.actor ||
    provenance.actor.platform === "system"
  ) {
    return "";
  }
  return (
    run.instruction.inputs ?? [
      { kind: "person" as const, text: run.instruction.text },
    ]
  )
    .filter((input) => input.kind === "person")
    .map((input) => input.text)
    .join("\n\n");
}

function lastLoadedSkillName(
  messages: readonly PiMessage[],
): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as {
      details?: unknown;
      isError?: unknown;
      role?: unknown;
      skill_name?: unknown;
      toolName?: unknown;
    };
    if (
      message.role !== "toolResult" ||
      message.toolName !== "loadSkill" ||
      message.isError === true
    ) {
      continue;
    }
    const details = message.details;
    const skillName =
      details && typeof details === "object" && "skill_name" in details
        ? (details as { skill_name?: unknown }).skill_name
        : message.skill_name;
    if (typeof skillName === "string" && skillName.trim()) {
      return skillName;
    }
  }
  return undefined;
}

/**
 * Load the skills that the Run's request invoked, as `loadSkill` loads them,
 * and return their `<invoked-skill>` prompt parts. Each one becomes the
 * active skill in turn, so the last one is active when the slice starts. A
 * resumed slice gets the same parts, so its prompt matches the saved one,
 * and does not record the loads again.
 */
export async function loadInvokedSkills(
  app: Pick<AppContext, "catalog" | "sql" | "stores">,
  args: {
    availableSkills: SkillMetadata[];
    conversationId: string;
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
      await recordLoadedSkill(app, args.conversationId, active ?? skill);
    }
    parts.push(renderInvokedSkill(result));
  }
  /* oxlint-enable no-await-in-loop */
  return parts;
}

/**
 * Make the last skill that `loadSkill` loaded earlier in this Turn active
 * again in a resumed slice, so its tool limits and files still apply. Without
 * one, the last invoked skill that `loadInvokedSkills` loaded stays active.
 * Skills from earlier Turns are never restored.
 */
export async function restoreActiveSkill(
  app: Pick<AppContext, "catalog">,
  args: {
    currentTurnMessages: readonly PiMessage[];
    resumed: boolean;
    skillSandbox: SkillSandbox;
  },
): Promise<void> {
  if (!args.resumed) {
    return;
  }
  const skillName = lastLoadedSkillName(args.currentTurnMessages);
  if (skillName) {
    await args.skillSandbox.loadSkill(app, skillName);
  }
}
