import { isDeepStrictEqual } from "node:util";
import type { AutomationEditFields } from "./edit-schema";
import { resolveTaskOutcomes } from "@/chat/task-outcomes";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { EventAutomation } from "@/db/event-automation";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import { findAutomationSkill } from "./skill";
import type { AutomationTask } from "@/db/automation-task";
import type { BaseContext } from "@/base-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";

export class AutomationEditError extends ToolInputError {
  readonly field: string | undefined;

  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
    this.name = "AutomationEditError";
  }
}

export function requireCredentialStart(
  automation: EventAutomation | ScheduledAutomation,
  isCreator: boolean,
): void {
  if (isCreator || automation.credentialMode !== "creator") return;
  const kind = "schedule" in automation ? "scheduled" : "event";
  throw new AutomationEditError(
    `This ${kind} automation uses its creator's credentials. Only the creator can resume it or run it now. Switch it to system credentials first.`,
    "credentialMode",
  );
}

export function changesAutomationTask(
  current: AutomationTask,
  input: AutomationEditFields,
): boolean {
  return input.task !== undefined && !isDeepStrictEqual(input.task, current);
}

export async function requireAutomationSkill(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext,
  task: AutomationTask,
  current: AutomationTask | undefined,
): Promise<void> {
  if (task.kind !== "skill") return;
  if (current?.kind === "skill" && current.skill === task.skill) return;
  if (await findAutomationSkill(app, task.skill)) return;
  throw new AutomationEditError(
    `The skill ${task.skill} is not installed. Choose an installed skill.`,
    "task.skill",
  );
}

export async function editAutomationFields(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  current: EventAutomation | ScheduledAutomation,
  input: AutomationEditFields,
  isCreator: boolean,
  changesExecution: boolean,
) {
  const kind = "schedule" in current ? "scheduled" : "event";
  if (input.credentialMode === "creator" && !isCreator) {
    throw new AutomationEditError(
      `Only the ${kind} automation creator can enable creator credential use.`,
      "credentialMode",
    );
  }
  let outcomes = current.outcomes;
  if (input.outcomes !== undefined) {
    for (const outcome of input.outcomes) {
      if (
        typeof outcome.destination !== "string" &&
        !current.outcomes.some((stored) => isDeepStrictEqual(stored, outcome))
      ) {
        throw new AutomationEditError(
          "Use the current Destination or the creator for a new message outcome.",
          "outcomes",
        );
      }
    }
    outcomes = [];
    for (const outcome of input.outcomes) {
      if (typeof outcome.destination === "string") {
        outcomes.push(
          ...(await resolveTaskOutcomes(
            app,
            [{ action: outcome.action, destination: outcome.destination }],
            current.destination,
            current.createdBy.slackUserId,
          )),
        );
      } else {
        outcomes.push({
          action: outcome.action,
          destination: outcome.destination,
        });
      }
    }
  }
  const task = input.task ?? current.task;
  await requireAutomationSkill(app, task, current.task);
  const modelId =
    input.modelId === undefined
      ? current.modelId
      : (input.modelId ?? undefined);
  const changesOutcomes = !isDeepStrictEqual(outcomes, current.outcomes);
  return {
    title: input.title ?? current.title,
    task,
    credentialMode:
      (changesExecution || changesOutcomes || modelId !== current.modelId) &&
      !isCreator
        ? ("system" as const)
        : (input.credentialMode ?? current.credentialMode),
    modelId,
    outcomes,
  };
}
