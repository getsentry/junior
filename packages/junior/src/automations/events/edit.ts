import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import { eventAutomationEditSchema } from "@/automations/edit-schema";
import { stableEventMatchKey } from "@sentry/junior-plugin-api";
import {
  AutomationEditError,
  changesAutomationTask,
  editAutomationFields,
} from "@/automations/edit-rules";
import type { EventCatalog } from "@/chat/events/catalog";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  requireSlackChannelMessageScope,
  slackChannelMessageTrigger,
} from "@/chat/events/slack-channel-messages";
import { requireEventAutomationTrigger } from "./tool-support";
import type { EventAutomation } from "@/db/event-automation";
import type * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";

function changesEventAutomationTrigger(
  current: EventAutomation["trigger"],
  next: EventAutomation["trigger"],
): boolean {
  const currentEvents = [...current.events].sort();
  const nextEvents = [...next.events].sort();
  return (
    current.namespace !== next.namespace ||
    current.identifier !== next.identifier ||
    currentEvents.length !== nextEvents.length ||
    currentEvents.some((event, index) => event !== nextEvents[index]) ||
    stableEventMatchKey(current.match) !== stableEventMatchKey(next.match) ||
    stableEventMatchKey(current.exclude) !== stableEventMatchKey(next.exclude)
  );
}

export async function editEventAutomation(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  current: EventAutomation,
  input: z.output<typeof eventAutomationEditSchema>,
  isCreator: boolean,
  catalog: EventCatalog,
  options?: { inputKeys: boolean },
): Promise<EventAutomation> {
  let trigger = current.trigger;
  if (input.trigger !== undefined) {
    const inputTrigger = slackChannelMessageTrigger(
      input.trigger,
      current.destination.channelId,
    );
    if (
      changesEventAutomationTrigger(current.trigger, inputTrigger) ||
      current.trigger.resourceType !== inputTrigger.resourceType
    ) {
      try {
        trigger = requireEventAutomationTrigger(catalog, inputTrigger, options);
      } catch (error) {
        if (error instanceof ToolInputError)
          throw new AutomationEditError(error.message, "trigger");
        throw error;
      }
    } else {
      trigger = { ...current.trigger, label: inputTrigger.label };
    }
  }
  const changesExecution =
    changesAutomationTask(current.task, input) ||
    changesEventAutomationTrigger(current.trigger, trigger);
  const next: EventAutomation = {
    ...current,
    ...(await editAutomationFields(
      app,
      current,
      input,
      isCreator,
      changesExecution,
    )),
    trigger,
  };
  try {
    return requireSlackChannelMessageScope(next);
  } catch (error) {
    if (error instanceof ToolInputError)
      throw new AutomationEditError(error.message, "trigger");
    throw error;
  }
}
