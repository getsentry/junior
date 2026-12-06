// The skills of a core Turn, from main's discovery and unlock rules. The
// step's `loadSkill` tool and the prompt's `<available-skills>` section both
// read discovery, so they list the same skills.
import type { AppContext } from "@/app/context-types";
import { discoverRunSkills, loadableSkills } from "@/chat/agent/skills";
import { loadConversationSkillNames } from "@/chat/conversations/projection";
import { missingAutomationSkillReason } from "@/chat/automations/skill";
import {
  findSkillByName,
  parseSkillInvocations,
  type SkillMetadata,
} from "@/chat/skills";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  instructionText,
  isAutomationRunInput,
  type TurnRequester,
} from "./requester";

/** Every discovered skill, and the ones that `loadSkill` can load. */
export type TurnSkills = {
  available: SkillMetadata[];
  loadable: SkillMetadata[];
};

// Main's invocation text: what people typed in this Turn, and an Automation
// run's instructions, which its system Actor carries. An Event's, a runtime
// input's or a parent agent's text invokes no skill. Each step reads the
// inputs again, so a `$name` in an input that arrives while the Turn runs
// unlocks its skill from the next step on.
function invocationText(inputs: TurnRequester["inputs"]): string {
  return inputs
    .filter(
      ({ payload, source }) =>
        !payload.runtimeInput &&
        source.kind !== "parent_message" &&
        (payload.actor.platform !== "system" || isAutomationRunInput(source)),
    )
    .map(({ payload, source }) => instructionText(payload, source))
    .join("\n\n");
}

/**
 * Finds the skills of one step of a core Turn: a manual-only skill is
 * loadable when a person's input invokes it, an Automation in skill mode
 * names it, or `loadSkill` loaded it earlier in the Conversation.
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
  // As on main, an Automation's run invokes the skill that it names, and
  // its text is not parsed for one.
  const automationSkills = inputs.flatMap(({ payload }) =>
    payload.automationSkill ? [payload.automationSkill] : [],
  );
  const missing = automationSkills.find(
    (name) => !findSkillByName(name, available),
  );
  if (missing) {
    throw new Error(missingAutomationSkillReason(missing));
  }
  return {
    available,
    loadable: loadableSkills(available, [
      ...(automationSkills.length
        ? automationSkills
        : parseSkillInvocations(invocationText(inputs), available)),
      ...conversationSkillNames,
    ]),
  };
}
