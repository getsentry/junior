import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import {
  discoverRunSkills,
  loadableSkills,
  recordLoadedSkill,
} from "@/chat/agent/skills";
import { loadThreadSkillNames } from "@/threads/projection";
import { loadSkillResult, renderInvokedSkill } from "@/chat/skill-load";
import {
  findSkillByName,
  missingAutomationSkillReason,
  parseSkillInvocations,
} from "@/chat/skills";
import type { SkillMetadata } from "@/chat/skill-types";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";
import {
  instructionText,
  isAutomationRunInput,
  type SourcedTurnInput,
  type TurnRequester,
} from "@/turn-records/requester";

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
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
  turn: Pick<ClaimedTurn, "threadId">,
  { inputs }: Pick<TurnRequester, "inputs">,
): Promise<TurnSkills> {
  const [available, threadSkillNames] = await Promise.all([
    discoverRunSkills(app, {}),
    loadThreadSkillNames(app, turn.threadId),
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
      ...threadSkillNames,
    ]),
  };
}

export async function loadInvokedSkills(
  app: Pick<BaseContext, "config" | "sql" | "paths"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
  turn: Pick<ClaimedTurn, "threadId">,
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
      await recordLoadedSkill(app, turn.threadId, skill);
      parts.set(input.inputId, [
        ...(parts.get(input.inputId) ?? []),
        renderInvokedSkill(result),
      ]);
    }
  }
  /* oxlint-enable no-await-in-loop */
  return parts;
}
