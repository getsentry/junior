import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AnnotatedObject, TaskOutcome } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { saveObjectAnnotations } from "@/threads/annotation-results";
import { ANNOTATION_SUBJECT_KINDS } from "@/threads/annotations";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/object-cards/annotation-subject";
import { fallbackShortTitle } from "@/threads/short-title";
import { effectiveTaskOutcomes } from "@/chat/task-outcomes";
import { destinationFilterValue, type AutomationDestination } from "./creator";
import {
  automationTaskDescription,
  type AutomationTask,
} from "@/db/automation-task";

export const automationResultFieldSchemas = {
  destination: z
    .object({
      id: z.string().min(1),
      channel: z.string().min(1),
      thread: z.string().min(1).nullable(),
    })
    .strict(),
  credential_mode: z.enum(["system", "creator"]),
  is_creator: z.boolean(),
  can_enable_creator_credentials: z.boolean(),
  outcomes: z
    .array(
      z
        .object({
          action: z.literal("send_message"),
          destination: z
            .object({
              channel: z.string().min(1),
              thread: z.string().min(1).nullable(),
            })
            .strict(),
        })
        .strict(),
    )
    .max(5),
  created_by: z
    .object({
      name: z.string().min(1).nullable(),
      username: z.string().min(1).nullable(),
    })
    .strict(),
};

export function automationResultFields(
  task: {
    createdBy: { fullName?: string | undefined; userName?: string | undefined };
    credentialMode: "system" | "creator";
    destination: AutomationDestination;
    outcomes: TaskOutcome[];
  },
  isCreator: boolean,
) {
  return {
    destination: {
      id: destinationFilterValue(task.destination),
      channel: task.destination.channelId,
      thread: null,
    },
    credential_mode: task.credentialMode,
    is_creator: isCreator,
    can_enable_creator_credentials: isCreator,
    outcomes: effectiveTaskOutcomes(task.outcomes, task.destination).map(
      (outcome) => ({
        action: outcome.action,
        destination: {
          channel: outcome.destination.channelId,
          thread: outcome.destination.threadTs ?? null,
        },
      }),
    ),
    created_by: {
      name: task.createdBy.fullName ?? null,
      username: task.createdBy.userName ?? null,
    },
  };
}

export async function saveAutomationCardResult<
  T extends { id: string; title: string | null; url: string | null },
>(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  automation: T,
  card: { task: AutomationTask; fallbackTitle: string },
  action: AnnotatedObject["action"],
) {
  const title =
    automation.title ??
    fallbackShortTitle(
      automationTaskDescription(card.task),
      card.fallbackTitle,
    );
  const annotation: AnnotatedObject = {
    action,
    kind: "object",
    objectType: "automation",
    key: automation.id,
    subject: { id: automation.id, kind: ANNOTATION_SUBJECT_KINDS.automation },
    title,
    url: automation.url,
  };
  return {
    automation,
    objectCards: await saveObjectAnnotations(
      app,
      threadId,
      CORE_ANNOTATION_PLUGIN,
      [annotation],
    ),
  };
}
