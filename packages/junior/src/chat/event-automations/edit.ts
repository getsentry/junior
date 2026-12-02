/** Shared event Automation edits. Plugins own event and match validation. */
import { eventAutomationEditSchema } from "@/chat/automations/edit-schema";
import { stableEventMatchKey } from "@sentry/junior-plugin-api";
import {
  AutomationEditError,
  changesAutomationTask,
  editAutomationFields,
} from "@/chat/automations/edit-rules";
import type { EventCatalog } from "@/chat/events/catalog";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  requireSlackChannelMessageScope,
  slackChannelMessageTrigger,
} from "@/chat/slack/channel-message-events";
import { requireEventAutomationTrigger } from "./tool-support";
import type { EventAutomation } from "./types";
import type * as z from "zod";
import type { AppContext } from "@/app/context-types";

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

/** Build a validated edit while retaining an unchanged, possibly unavailable trigger. */
export async function editEventAutomation(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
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
    // An unchanged selector may contain a now-unsupported match field. Keep it.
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
