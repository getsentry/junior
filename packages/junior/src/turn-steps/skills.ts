import type { AppContext } from "@/app/context-types";
import {
  discoverRunSkills,
  loadableSkills,
  recordLoadedSkill,
} from "@/chat/agent/skills";
import { loadThreadSkillNames } from "@/threads/projection";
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

export type TurnSkills = {
  available: SkillMetadata[];
  loadable: SkillMetadata[];
};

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
    loadThreadSkillNames(app, turn.conversationId),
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
