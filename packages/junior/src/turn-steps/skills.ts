// The skills of a core Turn, from main's discovery and unlock rules. The
// step's `loadSkill` tool and the prompt's `<available-skills>` section both
// read discovery, so they list the same skills.
import type { AppContext } from "@/app/context-types";
import {
  discoverRunSkills,
  loadableSkills,
  recordLoadedSkill,
} from "@/chat/agent/skills";
import { loadConversationSkillNames } from "@/conversations/projection";
import { missingAutomationSkillReason } from "@/automations/skill";
import { loadSkillResult, renderInvokedSkill } from "@/chat/skill-load";
import {
  findSkillByName,
  parseSkillInvocations,
  type SkillMetadata,
} from "@/chat/skills";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";
import {
  instructionText,
  isAutomationRunInput,
  type SourcedTurnInput,
  type TurnRequester,
} from "./requester";

/** Every discovered skill, and the ones that `loadSkill` can load. */
export type TurnSkills = {
  available: SkillMetadata[];
  loadable: SkillMetadata[];
};

// The skills that one input invokes. As on main, an Automation's run
// invokes the skill that it names, and its text is not parsed for one.
// Otherwise main's invocation text: what a person typed, and an Automation
// run's instructions, which its system Actor carries. An Event's, a runtime
// input's or a parent agent's text invokes no skill.
function invokedSkillNames(
  { payload, source }: Pick<SourcedTurnInput, "payload" | "source">,
  available: SkillMetadata[],
): string[] {
  if (payload.automationSkill) return [payload.automationSkill];
  if (
    payload.runtimeInput ||
    source.kind === "parent_message" ||
    (payload.actor.platform === "system" && !isAutomationRunInput(source))
  ) {
    return [];
  }
  return parseSkillInvocations(instructionText(payload, source), available);
}

/**
 * Finds the skills of one step of a core Turn: a manual-only skill is
 * loadable when a person's input invokes it, an Automation in skill mode
 * names it, or `loadSkill` loaded it earlier in the Conversation. Each step
 * reads the inputs again, so a `$name` in an input that arrives while the
 * Turn runs unlocks its skill from the next step on.
 */
export async function findTurnSkills(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "skillDiscovery" | "stores"
  >,
  turn: Pick<ClaimedTurn, "conversationId">,
  { inputs }: Pick<TurnRequester, "inputs">,
): Promise<TurnSkills> {
  const [available, conversationSkillNames] = await Promise.all([
    discoverRunSkills(app, {}),
    loadConversationSkillNames(app, turn.conversationId),
  ]);
  const missing = inputs
    .flatMap(({ payload }) =>
      payload.automationSkill ? [payload.automationSkill] : [],
    )
    .find((name) => !findSkillByName(name, available));
  if (missing) {
    throw new Error(missingAutomationSkillReason(missing));
  }
  return {
    available,
    loadable: loadableSkills(available, [
      ...inputs.flatMap((input) => invokedSkillNames(input, available)),
      ...conversationSkillNames,
    ]),
  };
}

/**
 * Loads the skills that a step's unread inputs invoke, as `loadSkill` loads
 * them, and gives each input's `<invoked-skill>` parts by input id. An input
 * is read once, so each invocation loads once. A skill that an earlier input
 * of the step invoked is not given again.
 */
export async function loadInvokedSkills(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "skillDiscovery" | "sql" | "stores"
  >,
  turn: Pick<ClaimedTurn, "conversationId">,
  inputs: readonly UnreadInput[],
): Promise<Map<string, string[]>> {
  const available = await discoverRunSkills(app, {});
  const parts = new Map<string, string[]>();
  const loaded = new Set<string>();
  /* oxlint-disable no-await-in-loop -- Skills load in invocation order, as the model's calls would. */
  for (const input of inputs) {
    const names = invokedSkillNames(
      {
        payload: turnInputPayloadSchema.parse(input.payload),
        source: inputSource(input.source),
      },
      available,
    ).filter((name) => !loaded.has(name));
    for (const name of names) {
      loaded.add(name);
      const { result, skill } = await loadSkillResult(app, available, name);
      await recordLoadedSkill(app, turn.conversationId, skill);
      parts.set(input.inputId, [
        ...(parts.get(input.inputId) ?? []),
        renderInvokedSkill(result),
      ]);
    }
  }
  /* oxlint-enable no-await-in-loop */
  return parts;
}
